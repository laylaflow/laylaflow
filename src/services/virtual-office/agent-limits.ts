// ===== Virtual Office — read and write an agent's spending limit and its monthly spend (server) =====

import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { deskModelProvider } from './desk-model-options'
import { monthStartUtc } from './agent-limit-rules'

export interface AgentLimits {
  monthlyBudgetMicrousd: number | null
  fallbackModel: string | null
}

export async function readAgentLimits(orgId: string, agentId: string): Promise<AgentLimits> {
  const { data, error } = await supabaseAdmin
    .from('office_agent_limits')
    .select('monthly_budget_microusd,fallback_model')
    .eq('org_id', orgId)
    .eq('agent_id', agentId)
    .maybeSingle()
  if (error) throw new Error(`Agent limits could not be read: ${error.message}`)
  const row = data as { monthly_budget_microusd?: number | string | null; fallback_model?: string | null } | null
  return {
    monthlyBudgetMicrousd: row?.monthly_budget_microusd == null ? null : Number(row.monthly_budget_microusd),
    fallbackModel: row?.fallback_model ? String(row.fallback_model) : null,
  }
}

export async function readAgentMonthSpend(orgId: string, agentId: string, now: Date = new Date()): Promise<{ costMicrousd: number; calls: number; monthStart: string }> {
  const monthStart = monthStartUtc(now)
  const { data, error } = await supabaseAdmin
    .from('office_agent_spend')
    .select('cost_microusd,calls')
    .eq('org_id', orgId)
    .eq('agent_id', agentId)
    .eq('month_start', monthStart)
    .maybeSingle()
  if (error) throw new Error(`Agent spend could not be read: ${error.message}`)
  const row = data as { cost_microusd?: number | string; calls?: number } | null
  return { costMicrousd: Number(row?.cost_microusd ?? 0), calls: Number(row?.calls ?? 0), monthStart }
}

export class AgentLimitError extends Error {}

/** Save an agent's limit and fallback. A null budget removes the limit. The agent must belong to the org. */
export async function writeAgentLimits(orgId: string, agentId: string, limits: AgentLimits): Promise<void> {
  if (limits.fallbackModel !== null && deskModelProvider(limits.fallbackModel) === null) {
    throw new AgentLimitError('Choose a supported fallback model (OpenAI GPT, Claude or Gemini).')
  }
  const { data: agent } = await supabaseAdmin.from('virtual_office_agents').select('id').eq('id', agentId).eq('org_id', orgId).maybeSingle()
  if (!agent) throw new AgentLimitError('That AI Employee no longer exists.')
  const { error } = await supabaseAdmin.from('office_agent_limits').upsert({
    agent_id: agentId,
    org_id: orgId,
    monthly_budget_microusd: limits.monthlyBudgetMicrousd,
    fallback_model: limits.fallbackModel,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'agent_id' })
  if (error) throw new Error(`Agent limits could not be saved: ${error.message}`)
}

/** Add one priced call to the agent's month. Never throws: spend tracking must not break a finished run. */
export async function recordAgentSpend(orgId: string, agentId: string, costMicrousd: number, now: Date = new Date()): Promise<void> {
  if (!Number.isFinite(costMicrousd) || costMicrousd <= 0) return
  const { error } = await supabaseAdmin.rpc('add_office_agent_spend', {
    p_org_id: orgId,
    p_agent_id: agentId,
    p_month: monthStartUtc(now),
    p_cost_microusd: Math.round(costMicrousd),
  })
  if (error) logger.error({ orgId, agentId, error }, 'Could not record agent spend')
}
