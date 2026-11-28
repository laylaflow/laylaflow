import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import type { AuthContext } from '@/lib/api-handler'
import { createDelegationTool, type ChildRunRecord, type DelegationSpecialist } from './agent-delegation'
import { createTaskBoardTool, SupabaseTaskBoardStore, type TaskBoardStore } from './agent-task-board'
import { retrieveMemories, type MemoryDeps } from './agent-memory'
import { actorFromContext } from './agent-memory-api'
import { SupabaseMemoryStore } from './agent-memory-supabase-store'
import { finalizeAiRunBudget, reserveAiRunBudget } from './ai-budget'
import type { LLMConfig, ReActResult, ToolDef } from './ai-orchestrator'

export class DelegationRunStateError extends Error {
  constructor(public readonly code: 'RUN_INTERRUPTED' | 'RUN_STATE_UNAVAILABLE') {
    super(code === 'RUN_INTERRUPTED' ? 'The delegated run is no longer active' : 'The delegated run state is unavailable')
    this.name = 'DelegationRunStateError'
  }
}

async function assertActiveRunRow(table: string, idColumn: string, id: string, orgId: string): Promise<void> {
  const { data, error } = await supabaseAdmin.from(table).select(idColumn).eq('org_id', orgId).eq(idColumn, id).eq('status', 'running').maybeSingle()
  if (error) throw new DelegationRunStateError('RUN_STATE_UNAVAILABLE')
  if (!data) throw new DelegationRunStateError('RUN_INTERRUPTED')
}


/**
 * Opt-in extensions for POST /api/v1/ai/agent/run (Phase 3). Both default to off,
 * so a run that does not ask for them behaves exactly as before.
 */

/** Maps an agent loop's usage totals to the evidence a budget settlement records (shared by main runs, fallbacks and sub-agents). */
export function settlementUsage(usage: ReActResult['totalTokens']) {
  return {
    inputTokens: usage.promptTokens, outputTokens: usage.completionTokens,
    cacheReadInputTokens: usage.cacheReadInputTokens, cacheWrite5mInputTokens: usage.cacheWrite5mInputTokens, cacheWrite1hInputTokens: usage.cacheWrite1hInputTokens,
    cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens, cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens,
    usageReported: usage.usageReported, providerRequestIds: usage.providerRequestIds,
    pricingRegion: usage.pricingRegion, pricingTier: usage.pricingTier, pricingRateType: usage.pricingRateType,
    // Never price a tenant's own key with the server's default pricing region or tier.
    allowServerPricingScopeFallback: false,
  }
}

export class RunExtensionError extends Error {
  constructor(message: string, public readonly code: 'INVALID_CONTEXT' | 'MEMORY_UNAVAILABLE') {
    super(message)
    this.name = 'RunExtensionError'
  }
}

export const RESERVED_CONTEXT_KEY = 'retrieved_memory'

/**
 * Retrieve memory the caller may read and merge it into the run's user-turn context.
 * The caller cannot supply or forge the reserved key, the memory text never goes
 * into the system prompt, and only a fixed note about it is returned for the prompt.
 * If memory was requested but cannot be read the run is refused: silently running
 * without it would give an answer the person did not ask for.
 */
export async function prepareRunMemory(input: {
  ctx: AuthContext
  query: string
  context: unknown
  deps?: MemoryDeps
  config?: LLMConfig
  runId?: string
}): Promise<{ context: Record<string, unknown> | undefined; systemNote: string | null; memoryIds: string[] }> {
  const { context } = input
  if (context !== undefined && (typeof context !== 'object' || context === null || Array.isArray(context))) {
    throw new RunExtensionError('context must be a JSON object when memory is enabled', 'INVALID_CONTEXT')
  }
  const base = context as Record<string, unknown> | undefined
  if (base && RESERVED_CONTEXT_KEY in base) {
    throw new RunExtensionError(`context.${RESERVED_CONTEXT_KEY} is reserved for retrieved memory`, 'INVALID_CONTEXT')
  }
  try {
    const actor = await actorFromContext(input.ctx)
    const retrieved = await retrieveMemories(input.deps ?? { store: new SupabaseMemoryStore() }, actor, { query: input.query, ...(input.config && input.runId ? { semantic: { config: input.config, runId: input.runId } } : {}) })
    if (retrieved.entries.length === 0) return { context: base, systemNote: null, memoryIds: [] }
    return { context: { ...(base ?? {}), ...retrieved.context }, systemNote: retrieved.systemNote, memoryIds: retrieved.entries.map(entry => entry.id) }
  } catch (error) {
    logger.error({ orgId: input.ctx.orgId, error }, 'Memory retrieval failed for agent run')
    throw new RunExtensionError('Agent memory is temporarily unavailable', 'MEMORY_UNAVAILABLE')
  }
}

/**
 * Delegation for a run. Only read tools built for this run are lendable (project
 * credential reads and admin-classified read-only MCP tools): approval-proposal
 * tools, MCP propose-only tools and memory tools are never passed down, and the child
 * always uses the model the policy already approved for the parent. Each child
 * reserves its own budget before running and is always settled.
 */
export function buildRunDelegationTool(input: {
  orgId: string
  runId: string
  config: LLMConfig
  readTools: ToolDef[]
  signal?: AbortSignal
  /** Absolute root-run deadline; child and grandchild calls inherit this cap. */
  deadlineAt?: number
  /** Shared task board. When given, every child gets its own board tool bound to its own run id. */
  board?: TaskBoardStore
  /** Active direct reports of the current office manager, already tenant-scoped. */
  specialists?: DelegationSpecialist[]
  /** Resolves a selected specialist's own active direct reports for the next delegation level. */
  specialistsForRole?: (roleId: string) => DelegationSpecialist[]
  /** Re-checks policy before each sub-agent model request; may throw to stop the child. The record carries the model the child runs on. */
  beforeModelCall?: (record: ChildRunRecord) => Promise<void>
}): ToolDef | null {
  const { orgId, runId, config } = input
  return createDelegationTool({
    childTools: input.board ? ({ childRunId, rootRunId, depth }) => [createTaskBoardTool({ store: input.board!, orgId, rootRunId, agentRunId: childRunId, depth })] : undefined,
    parentRunId: runId,
    depth: 0,
    config,
    grantableTools: input.readTools,
    specialists: input.specialists,
    specialistsForRole: input.specialistsForRole,
    signal: input.signal,
    deadlineAt: input.deadlineAt,
    // beforeModelCall is defined below — do NOT pass through here (duplicate-property).
    reserveBudget: async (childRunId, tokens) => {
      try {
        const result = await reserveAiRunBudget(orgId, childRunId, tokens, { operation: 'agent_delegation', provider: config.provider, model: config.model })
        return result.allowed
      } catch (error) {
        logger.error({ orgId, runId, childRunId, error }, 'Delegation budget reservation failed; child refused')
        return false
      }
    },
    settleBudget: async (childRunId, actualTokens, status, usage) => {
      try {
        // The same usage evidence the main run records, so a sub-agent's provider request ids and token kinds
        // reach cost reconciliation too. A child that failed part-way sends only the request ids of the requests that reached the provider; a failed run keeps its full reservation.
        await finalizeAiRunBudget(orgId, childRunId, actualTokens, status, usage ? settlementUsage(usage) : {})
      } catch (error) {
        logger.error({ orgId, runId, childRunId, error }, 'Delegation budget settlement failed')
      }
    },
    // Provenance is required: if the child cannot be recorded it does not run (its budget is still settled).
    onChildStarted: async record => {
      // The child may only be attached to a live parent in this run tree. A root
      // recovery sweep can close the root while a younger nested child is still
      // below the stale cutoff, so every handoff checks the root as well.
      await Promise.all([
        assertActiveRunRow('agent_runs', 'id', runId, orgId),
        ...(record.depth > 1 ? [assertActiveRunRow(TABLES.agent_delegation_runs, 'child_run_id', record.parentRunId, orgId)] : []),
      ])
      const { error } = await supabaseAdmin.from(TABLES.agent_delegation_runs).insert({
        child_run_id: record.childRunId, org_id: orgId, parent_run_id: record.parentRunId, depth: record.depth,
        tool_names: record.toolNames.slice(0, 20), ...(record.specialistRoleId ? { office_role_id: record.specialistRoleId } : {}), status: 'running',
      })
      if (error) {
        logger.error({ orgId, runId, childRunId: record.childRunId, error }, 'Delegation provenance could not be recorded')
        throw new DelegationRunStateError('RUN_STATE_UNAVAILABLE')
      }
    },
    // Best effort: the outcome is also in the parent's tool result.
    onChildFinished: async (record, outcome, trace) => {
      const { data, error } = await supabaseAdmin.from(TABLES.agent_delegation_runs).update({
        status: outcome.status, error_code: outcome.code ? outcome.code.slice(0, 80) : null, total_tokens: outcome.totalTokens ?? null, tool_calls: outcome.toolCalls ?? null, ...(trace ? { trace } : {}), finished_at: new Date().toISOString(),
      // The recovery sweep may have closed this child while its original request was
      // still unwinding. Only a currently-running row may be finalized by that worker;
      // the status predicate is part of the UPDATE, so the check and write are atomic.
      // In particular, a late provider response cannot replace RUN_INTERRUPTED with
      // completed (or overwrite a cancellation/recovery decision).
      }).eq('org_id', orgId).eq('child_run_id', record.childRunId).eq('status', 'running').select('child_run_id').maybeSingle()
      if (error) {
        logger.error({ orgId, runId, childRunId: record.childRunId, error }, 'Delegation outcome could not be recorded')
        throw new DelegationRunStateError('RUN_STATE_UNAVAILABLE')
      }
      // No returned row means recovery/cancellation won the race (or the row is
      // missing). Do not report this worker's late result as authoritative.
      return Boolean(data?.child_run_id)
    },
    beforeModelCall: async record => {
      // Fence every child provider request against the root, immediate parent
      // and child rows. This stops a younger nested child after its root was swept.
      await Promise.all([
        assertActiveRunRow('agent_runs', 'id', runId, orgId),
        ...(record.depth > 1 ? [assertActiveRunRow(TABLES.agent_delegation_runs, 'child_run_id', record.parentRunId, orgId)] : []),
        assertActiveRunRow(TABLES.agent_delegation_runs, 'child_run_id', record.childRunId, orgId),
      ])
      await input.beforeModelCall?.(record)
    },
  })
}

/** The root agent's task-board tool (it coordinates the board). Children get theirs through delegation. */
export function buildRunTaskBoardTool(input: { orgId: string; runId: string; store?: TaskBoardStore }): ToolDef {
  return createTaskBoardTool({ store: input.store ?? new SupabaseTaskBoardStore(), orgId: input.orgId, rootRunId: input.runId, agentRunId: input.runId, depth: 0 })
}
