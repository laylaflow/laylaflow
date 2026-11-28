import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { finalizeAiRunBudget } from '@/services/ai-budget'
import type { RouteAttempt } from '@/services/ai-routing'
import type { AgentRunTrace } from '@/services/agent-run-trace'
import { provisionAgentDesk, completeAgentDesk } from '@/services/virtual-office-agent-desks'

export type AgentRunStatus = 'running' | 'completed' | 'failed'
export type AgentToolActionStatus = 'running' | 'succeeded' | 'failed'

export class AgentRunStateError extends Error {
  constructor(public readonly code: 'RUN_INTERRUPTED' | 'RUN_STATE_UNAVAILABLE') {
    super(code === 'RUN_INTERRUPTED' ? 'Agent run is no longer active' : 'Agent run state is unavailable')
    this.name = 'AgentRunStateError'
  }
}

/** Re-check the durable root-run lease before any later model request. */
export async function assertAgentRunActive(params: { runId: string; orgId: string; userId: string }): Promise<void> {
  const { data, error } = await supabaseAdmin.from('agent_runs').select('id')
    .eq('id', params.runId).eq('org_id', params.orgId).eq('user_id', params.userId).eq('status', 'running').maybeSingle()
  if (error) throw new AgentRunStateError('RUN_STATE_UNAVAILABLE')
  if (!data) throw new AgentRunStateError('RUN_INTERRUPTED')
}

export async function startAgentRunAudit(params: {
  runId: string
  orgId: string
  userId: string
  projectId?: string
  parentRunId?: string
  officeRoleId?: string
  provider: 'openai' | 'anthropic' | 'local'
  model: string
  enabledToolCount: number
}) {
  const { error } = await supabaseAdmin.from('agent_runs').insert({
    id: params.runId,
    org_id: params.orgId,
    user_id: params.userId,
    project_id: params.projectId || null,
    parent_run_id: params.parentRunId || null,
    office_role_id: params.officeRoleId || null,
    provider: params.provider,
    model: params.model,
    status: 'running',
    enabled_tool_count: params.enabledToolCount,
  })
  if (error) {
    logger.error({ runId: params.runId, orgId: params.orgId, error }, 'Could not create durable agent run audit record')
    throw new Error('Agent run audit storage is unavailable')
  }

  // Provision a virtual office agent desk for this run so the agent
  // appears on the office grid alongside human desks. Best-effort: a
  // provisioning failure (e.g. the member has no desk, the office is
  // full) is logged and swallowed — the agent run still proceeds. The
  // desk is keyed by runId; the RPC is idempotent so a retry is safe.
  try {
    // Look up the member id for this user in this org.
    const { data: memberRow } = await supabaseAdmin
      .from('organization_members')
      .select('id')
      .eq('org_id', params.orgId)
      .eq('user_id', params.userId)
      .eq('status', 'active')
      .maybeSingle()
    // Delegated child runs get their own desk next to the parent agent desk
    // (parent_run_id links them so the floor can draw delegation lines).
    if (memberRow) {
      await provisionAgentDesk({
        orgId: params.orgId,
        agentRunId: params.runId,
        memberId: String((memberRow as Record<string, unknown>).id),
        model: params.model,
        provider: params.provider,
        ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
      })
    }
  } catch (deskErr) {
    logger.warn({ deskErr, runId: params.runId, orgId: params.orgId }, 'Agent desk provisioning failed (non-blocking)')
  }
}

/**
 * The agent_runs.provider column only allows these three providers. A routed attempt's provider is a
 * plain string, so anything else is dropped here instead of failing the audit update on the constraint.
 */
export function agentRunProvider(value: string | undefined): 'openai' | 'anthropic' | 'local' | undefined {
  return value === 'openai' || value === 'anthropic' || value === 'local' ? value : undefined
}

export async function finishAgentRunAudit(params: {
  runId: string
  orgId: string
  userId: string
  status: Exclude<AgentRunStatus, 'running'>
  toolCount?: number
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  cacheReadInputTokens?: number
  cacheWrite5mInputTokens?: number
  cacheWrite1hInputTokens?: number
  cacheWrite30mInputTokens?: number
  cacheWrite12hInputTokens?: number
  errorCode?: string
  budgetReserved?: boolean
  usageReported?: boolean
  providerRequestIds?: string[]
  pricingRegion?: string | null
  pricingTier?: string | null
  pricingRateType?: string | null
  allowServerPricingScopeFallback?: boolean
  /** Reservation to settle when it is not the run id (a fallback attempt reserves under its own id). */
  budgetRunId?: string
  /** Provider/model that actually served the run, when governed routing chose a fallback. */
  provider?: 'openai' | 'anthropic' | 'local'
  model?: string
  /** Metadata-only model attempts; only written when an AI model policy applied. */
  routing?: RouteAttempt[]
  /** Secret-free decision trail (see agent-run-trace.ts). */
  trace?: AgentRunTrace
}) {
  const { data, error } = await supabaseAdmin.from('agent_runs').update({
    status: params.status,
    tool_count: Math.max(0, Math.min(20, Math.trunc(params.toolCount || 0))),
    prompt_tokens: Math.max(0, Math.trunc(params.promptTokens || 0)),
    completion_tokens: Math.max(0, Math.trunc(params.completionTokens || 0)),
    total_tokens: Math.max(0, Math.trunc(params.totalTokens || 0)),
    error_code: params.errorCode || null,
    finished_at: new Date().toISOString(),
    ...(params.trace ? { trace: params.trace } : {}),
    ...(params.provider ? { provider: params.provider } : {}),
    ...(params.model ? { model: params.model.slice(0, 120) } : {}),
    ...(params.routing ? { routing: params.routing.slice(0, 6).map(attempt => ({ provider: attempt.provider, model: attempt.model, role: attempt.role, outcome: attempt.outcome, ...(attempt.code ? { code: attempt.code } : {}) })) } : {}),
  }).eq('id', params.runId).eq('org_id', params.orgId).eq('user_id', params.userId).eq('status', 'running').select('id').maybeSingle()
  if (error) {
    logger.error({ runId: params.runId, error }, 'Could not finalize durable agent run audit record')
    // Try to preserve billing evidence even when the audit write itself failed. The
    // pending-settlement record is durable and can be reconciled by the worker.
    if (params.budgetReserved) {
      try {
        await finalizeAiRunBudget(params.orgId, params.budgetRunId || params.runId, params.totalTokens || 0, 'failed', { inputTokens: params.promptTokens, outputTokens: params.completionTokens, cacheReadInputTokens: params.cacheReadInputTokens, cacheWrite5mInputTokens: params.cacheWrite5mInputTokens, cacheWrite1hInputTokens: params.cacheWrite1hInputTokens, cacheWrite30mInputTokens: params.cacheWrite30mInputTokens, cacheWrite12hInputTokens: params.cacheWrite12hInputTokens, usageReported: params.usageReported, providerRequestIds: params.providerRequestIds, pricingRegion: params.pricingRegion, pricingTier: params.pricingTier, pricingRateType: params.pricingRateType, allowServerPricingScopeFallback: params.allowServerPricingScopeFallback })
      } catch (settlementError) {
        logger.error({ runId: params.runId, settlementError }, 'Failed run budget settlement will require reconciliation')
      }
    }
    throw new Error('Could not finalize agent run audit record')
  }
  const committed = Boolean(data?.id)
  // A recovery sweep may have closed this run while its original request was still
  // in flight. The conditional UPDATE above is the fence: a late response cannot
  // replace RUN_INTERRUPTED with completed. Its reservation still needs settlement.
  if (params.budgetReserved) {
    await finalizeAiRunBudget(params.orgId, params.budgetRunId || params.runId, params.totalTokens || 0, committed ? params.status : 'failed', { inputTokens: params.promptTokens, outputTokens: params.completionTokens, cacheReadInputTokens: params.cacheReadInputTokens, cacheWrite5mInputTokens: params.cacheWrite5mInputTokens, cacheWrite1hInputTokens: params.cacheWrite1hInputTokens, cacheWrite30mInputTokens: params.cacheWrite30mInputTokens, cacheWrite12hInputTokens: params.cacheWrite12hInputTokens, usageReported: params.usageReported, providerRequestIds: params.providerRequestIds, pricingRegion: params.pricingRegion, pricingTier: params.pricingTier, pricingRateType: params.pricingRateType, allowServerPricingScopeFallback: params.allowServerPricingScopeFallback })
  }
  if (!committed) logger.warn({ runId: params.runId, orgId: params.orgId }, 'Late agent completion fenced by recovery or cancellation')

  // Complete the virtual office agent desk for this run. Best-effort:
  // marks the desk as completed/failed on the office grid and
  // snapshots the tool_calls, total_tokens, and child_count. A
  // failure is logged and swallowed — the agent run is already
  // committed; the desk just stays in 'active' status until the
  // next office refresh surfaces the stale state.
  try {
    // Count depth-1 delegated children for the child_count snapshot.
    let childCount = 0
    try {
      const { count } = await supabaseAdmin
        .from('agent_delegation_runs')
        .select('child_run_id', { count: 'exact', head: true })
        .eq('org_id', params.orgId)
        .eq('parent_run_id', params.runId)
      childCount = count ?? 0
    } catch {
      // Non-blocking — child_count is a nice-to-have, not critical.
    }
    await completeAgentDesk({
      orgId: params.orgId,
      agentRunId: params.runId,
      // A late completion fenced out by recovery or cancellation must not show the desk as completed.
      status: committed ? params.status : 'failed',
      toolCalls: Math.max(0, Math.min(20, Math.trunc(params.toolCount || 0))),
      totalTokens: Math.max(0, Math.trunc(params.totalTokens || 0)),
      childCount,
    })
  } catch (deskErr) {
    logger.warn({ deskErr, runId: params.runId, orgId: params.orgId }, 'Agent desk completion failed (non-blocking)')
  }

  return committed
}

export async function startAgentToolAction(params: {
  runId: string
  orgId: string
  userId: string
  toolName: string
  integrationId: string
  operation: string
}): Promise<string> {
  const { data, error } = await supabaseAdmin.from('agent_tool_actions').insert({
    run_id: params.runId,
    org_id: params.orgId,
    user_id: params.userId,
    tool_name: params.toolName.slice(0, 64),
    integration_id: params.integrationId.slice(0, 80),
    operation: params.operation.slice(0, 100),
    status: 'running',
  }).select('id').single()
  if (error || !data?.id) {
    logger.error({ runId: params.runId, integrationId: params.integrationId, operation: params.operation, error }, 'Could not create durable agent tool audit record')
    throw new Error('Tool audit storage is unavailable; tool execution was blocked')
  }
  return String(data.id)
}

export async function finishAgentToolAction(params: {
  actionId: string
  runId: string
  orgId: string
  userId: string
  status: Exclude<AgentToolActionStatus, 'running'>
  durationMs: number
  errorCode?: string
}) {
  const { error } = await supabaseAdmin.from('agent_tool_actions').update({
    status: params.status,
    duration_ms: Math.max(0, Math.min(2_147_483_647, Math.trunc(params.durationMs))),
    error_code: params.errorCode || null,
    finished_at: new Date().toISOString(),
  }).eq('id', params.actionId).eq('run_id', params.runId).eq('org_id', params.orgId).eq('user_id', params.userId)
  if (error) {
    logger.error({ runId: params.runId, actionId: params.actionId, error }, 'Could not finalize durable agent tool audit record')
    throw new Error('Could not finalize agent tool audit record')
  }
}

