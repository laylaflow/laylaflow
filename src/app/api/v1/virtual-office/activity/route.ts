import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/virtual-office/activity
 *
 * Returns a chronological audit log of agent actions in the org —
 * tool calls, proposals, and run completions, written in plain English.
 * The UI renders this as a live office ticker (bottom drawer / right
 * sidebar) so the user can see what every agent is doing in real time.
 *
 * Member-and-above. Returns the 50 most recent events.
 */
interface ActivityEvent {
  id: string
  timestamp: string
  kind: 'tool_call' | 'proposal' | 'run_completed' | 'run_failed'
  agentRunId: string
  agentModel: string
  summary: string
  tone: 'ok' | 'fail' | 'info'
}

const handlers = createHandlers({
  async GET(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)

    // Load recent agent runs (completed/failed), tool actions, and proposals
    // in parallel, then merge into a single chronological timeline.
    const [runsResult, toolsResult, proposalsResult] = await Promise.all([
      supabaseAdmin
        .from(TABLES.agent_runs)
        .select('id, model, status, started_at, finished_at, tool_count, total_tokens')
        .eq('org_id', ctx.orgId)
        .in('status', ['completed', 'failed'])
        .order('finished_at', { ascending: false })
        .limit(20),
      supabaseAdmin
        .from('agent_tool_actions')
        .select('id, run_id, tool_name, integration_id, operation, status, started_at, finished_at')
        .eq('org_id', ctx.orgId)
        .in('status', ['succeeded', 'failed'])
        .order('started_at', { ascending: false })
        .limit(30),
      supabaseAdmin
        .from(TABLES.agent_action_proposals)
        .select('id, run_id, title, status, created_at')
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false })
        .limit(20),
    ])

    if (runsResult.error || toolsResult.error || proposalsResult.error) {
      log.error({ runsError: runsResult.error, toolsError: toolsResult.error, proposalsError: proposalsResult.error }, 'Failed to load office activity')
      return serverError('Failed to load office activity')
    }

    // Build a model lookup for the tool actions and proposals so we
    // can surface the agent model in each event.
    const runsById = new Map<string, string>()
    for (const run of (runsResult.data || []) as Record<string, unknown>[]) {
      runsById.set(String(run.id), String(run.model || ''))
    }

    const events: ActivityEvent[] = []

    // Agent run completions/failures
    for (const run of (runsResult.data || []) as Record<string, unknown>[]) {
      const status = String(run.status)
      const model = String(run.model || '')
      const ts = run.finished_at ? String(run.finished_at) : String(run.started_at || '')
      const toolCount = Number(run.tool_count || 0)
      const tokens = Number(run.total_tokens || 0)
      events.push({
        id: `run-${run.id}`,
        timestamp: ts,
        kind: status === 'completed' ? 'run_completed' : 'run_failed',
        agentRunId: String(run.id),
        agentModel: model,
        summary: status === 'completed'
          ? `Agent (${model}) completed · ${toolCount} tool calls · ${tokens} tokens`
          : `Agent (${model}) failed`,
        tone: status === 'completed' ? 'ok' : 'fail',
      })
    }

    // Tool actions
    for (const action of (toolsResult.data || []) as Record<string, unknown>[]) {
      const status = String(action.status)
      const toolName = String(action.tool_name || '')
      const operation = String(action.operation || '')
      const runId = String(action.run_id)
      const model = runsById.get(runId) || ''
      const ts = action.finished_at ? String(action.finished_at) : String(action.started_at || '')
      events.push({
        id: `tool-${action.id}`,
        timestamp: ts,
        kind: 'tool_call',
        agentRunId: runId,
        agentModel: model,
        summary: status === 'succeeded'
          ? `${toolName}.${operation} succeeded${model ? ` (${model})` : ''}`
          : `${toolName}.${operation} failed${model ? ` (${model})` : ''}`,
        tone: status === 'succeeded' ? 'ok' : 'fail',
      })
    }

    // Proposals
    for (const proposal of (proposalsResult.data || []) as Record<string, unknown>[]) {
      const title = String(proposal.title || '')
      const runId = String(proposal.run_id)
      const model = runsById.get(runId) || ''
      const ts = String(proposal.created_at || '')
      const status = String(proposal.status || 'pending')
      events.push({
        id: `proposal-${proposal.id}`,
        timestamp: ts,
        kind: 'proposal',
        agentRunId: runId,
        agentModel: model,
        summary: status === 'pending'
          ? `Approval requested: ${title}${model ? ` (${model})` : ''}`
          : `Proposal ${status}: ${title}`,
        tone: 'info',
      })
    }

    // Sort by timestamp descending, take the top 50
    events.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    const topEvents = events.slice(0, 50)

    log.info({ count: topEvents.length }, 'Office activity loaded')
    return ok({ events: topEvents, count: topEvents.length })
  },
})

export const { GET } = handlers
