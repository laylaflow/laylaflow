import logger from '@/lib/logger'
import type { AuthContext } from '@/lib/api-handler'
import { createDelegationTool } from './agent-delegation'
import { retrieveMemories, type MemoryDeps } from './agent-memory'
import { actorFromContext } from './agent-memory-api'
import { SupabaseMemoryStore } from './agent-memory-supabase-store'
import { finalizeAiRunBudget, reserveAiRunBudget } from './ai-budget'
import type { LLMConfig, ToolDef } from './ai-orchestrator'

/**
 * Opt-in extensions for POST /api/v1/ai/agent/run (Phase 3). Both default to off,
 * so a run that does not ask for them behaves exactly as before.
 */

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
    const retrieved = await retrieveMemories(input.deps ?? { store: new SupabaseMemoryStore() }, actor, { query: input.query })
    if (retrieved.entries.length === 0) return { context: base, systemNote: null, memoryIds: [] }
    return { context: { ...(base ?? {}), ...retrieved.context }, systemNote: retrieved.systemNote, memoryIds: retrieved.entries.map(entry => entry.id) }
  } catch (error) {
    logger.error({ orgId: input.ctx.orgId, error }, 'Memory retrieval failed for agent run')
    throw new RunExtensionError('Agent memory is temporarily unavailable', 'MEMORY_UNAVAILABLE')
  }
}

/**
 * Delegation for a run. Only the read tools built for this run are lendable:
 * approval-proposal tools and MCP tools are never passed down, and the child
 * always uses the model the policy already approved for the parent. Each child
 * reserves its own budget before running and is always settled.
 */
export function buildRunDelegationTool(input: {
  orgId: string
  runId: string
  config: LLMConfig
  readTools: ToolDef[]
  signal?: AbortSignal
}): ToolDef | null {
  const { orgId, runId, config } = input
  return createDelegationTool({
    parentRunId: runId,
    depth: 0,
    config,
    grantableTools: input.readTools,
    signal: input.signal,
    reserveBudget: async (childRunId, tokens) => {
      try {
        const result = await reserveAiRunBudget(orgId, childRunId, tokens, { operation: 'agent_delegation', provider: config.provider, model: config.model })
        return result.allowed
      } catch (error) {
        logger.error({ orgId, runId, childRunId, error }, 'Delegation budget reservation failed; child refused')
        return false
      }
    },
    settleBudget: async (childRunId, actualTokens, status) => {
      try {
        await finalizeAiRunBudget(orgId, childRunId, actualTokens, status)
      } catch (error) {
        logger.error({ orgId, runId, childRunId, error }, 'Delegation budget settlement failed')
      }
    },
    onChildStarted: record => { logger.info({ orgId, runId, childRunId: record.childRunId, depth: record.depth, toolNames: record.toolNames }, 'Agent delegation child started') },
  })
}
