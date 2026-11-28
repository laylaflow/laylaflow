/**
 * End-of-Day Standup Digest — summarizes the Virtual Office activity.
 *
 * Builds a plain-English summary of what the office accomplished
 * today: how many agent runs completed, how many tool calls were
 * made, how many proposals are pending, and what errors occurred.
 * The summary is returned as text; the route can send it via Slack,
 * WhatsApp, or email using the existing notification infrastructure.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export interface StandupDigest {
  orgId: string
  date: string
  agentRunsTotal: number
  agentRunsCompleted: number
  agentRunsFailed: number
  toolCallsTotal: number
  proposalsPending: number
  proposalsApproved: number
  proposalsRejected: number
  agentDesksActive: number
  agentDesksCompleted: number
  summary: string
}

/**
 * Build the end-of-day standup digest for an org. Queries agent_runs,
 * agent_tool_actions, agent_action_proposals, and
 * virtual_office_agent_desks for today's activity and returns a
 * plain-English summary.
 */
export async function buildStandupDigest(orgId: string): Promise<StandupDigest | null> {
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayStartIso = todayStart.toISOString()

  const [runsResult, toolsResult, proposalsResult, desksResult] = await Promise.all([
    supabaseAdmin
      .from(TABLES.agent_runs)
      .select('id, status, tool_count, total_tokens')
      .eq('org_id', orgId)
      .gte('started_at', todayStartIso),
    supabaseAdmin
      .from('agent_tool_actions')
      .select('id, status')
      .eq('org_id', orgId)
      .gte('started_at', todayStartIso),
    supabaseAdmin
      .from(TABLES.agent_action_proposals)
      .select('id, status')
      .eq('org_id', orgId)
      .gte('created_at', todayStartIso),
    supabaseAdmin
      .from(TABLES.virtual_office_agent_desks)
      .select('id, status')
      .eq('org_id', orgId),
  ])

  if (runsResult.error || toolsResult.error || proposalsResult.error || desksResult.error) {
    logger.error({ orgId, runsError: runsResult.error, toolsError: toolsResult.error, proposalsError: proposalsResult.error, desksError: desksResult.error }, 'Failed to build standup digest')
    return null
  }

  const runs = (runsResult.data || []) as Record<string, unknown>[]
  const tools = (toolsResult.data || []) as Record<string, unknown>[]
  const proposals = (proposalsResult.data || []) as Record<string, unknown>[]
  const desks = (desksResult.data || []) as Record<string, unknown>[]

  const runsCompleted = runs.filter(r => String(r.status) === 'completed').length
  const runsFailed = runs.filter(r => String(r.status) === 'failed').length
  const toolCallsTotal = tools.length
  const proposalsPending = proposals.filter(p => String(p.status) === 'pending').length
  const proposalsApproved = proposals.filter(p => String(p.status) === 'approved').length
  const proposalsRejected = proposals.filter(p => String(p.status) === 'rejected').length
  const desksActive = desks.filter(d => String(d.status) === 'active').length
  const desksCompleted = desks.filter(d => String(d.status) === 'completed').length

  const dateStr = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })

  const parts: string[] = []
  parts.push(`📋 LaylaFlow Virtual Office — Daily Standup for ${dateStr}`)
  parts.push('')
  parts.push(`Today your office processed ${runs.length} agent run${runs.length === 1 ? '' : 's'}:`)
  parts.push(`  ✅ ${runsCompleted} completed`)
  parts.push(`  ❌ ${runsFailed} failed`)
  parts.push(`  🔧 ${toolCallsTotal} tool call${toolCallsTotal === 1 ? '' : 's'} made`)
  parts.push('')
  if (proposalsPending > 0) {
    parts.push(`⏳ ${proposalsPending} item${proposalsPending === 1 ? '' : 's'} waiting for your sign-off`)
  }
  if (proposalsApproved > 0) {
    parts.push(`✅ ${proposalsApproved} proposal${proposalsApproved === 1 ? '' : 's'} approved`)
  }
  if (proposalsRejected > 0) {
    parts.push(`❌ ${proposalsRejected} proposal${proposalsRejected === 1 ? '' : 's'} rejected`)
  }
  if (proposals.length === 0) {
    parts.push('No approval requests today.')
  }
  parts.push('')
  parts.push(`🏢 Office status: ${desksActive} active agent${desksActive === 1 ? '' : 's'}, ${desksCompleted} completed desk${desksCompleted === 1 ? '' : 's'}`)
  if (runsFailed > 0) {
    parts.push('')
    parts.push(`⚠️ ${runsFailed} run${runsFailed === 1 ? '' : 's'} failed — check the Virtual Office for details.`)
  }

  const summary = parts.join('\n')

  return {
    orgId,
    date: dateStr,
    agentRunsTotal: runs.length,
    agentRunsCompleted: runsCompleted,
    agentRunsFailed: runsFailed,
    toolCallsTotal,
    proposalsPending,
    proposalsApproved,
    proposalsRejected,
    agentDesksActive: desksActive,
    agentDesksCompleted: desksCompleted,
    summary,
  }
}
