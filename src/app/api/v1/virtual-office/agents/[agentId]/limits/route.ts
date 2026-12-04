import { badRequest, createHandlers, forbidden, notFound, ok, serverError } from '@/lib/api-handler'
import { AgentLimitError, readAgentLimits, readAgentMonthSpend, writeAgentLimits } from '@/services/virtual-office/agent-limits'
import { FALLBACK_ALLOWANCE, microusdToUsd, usdToMicrousd } from '@/services/virtual-office/agent-limit-rules'
import { supabaseAdmin } from '@/lib/db'

const MAX_BUDGET_USD = 100_000

async function agentExists(orgId: string, agentId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from('virtual_office_agents').select('id').eq('id', agentId).eq('org_id', orgId).maybeSingle()
  return Boolean(data)
}

async function snapshot(orgId: string, agentId: string) {
  const [limits, spend] = await Promise.all([readAgentLimits(orgId, agentId), readAgentMonthSpend(orgId, agentId)])
  return {
    monthlyBudgetUsd: limits.monthlyBudgetMicrousd === null ? null : microusdToUsd(limits.monthlyBudgetMicrousd),
    fallbackModel: limits.fallbackModel,
    spentUsd: Math.round((spend.costMicrousd / 1_000_000) * 10_000) / 10_000,
    calls: spend.calls,
    monthStart: spend.monthStart,
    fallbackAllowancePercent: Math.round(FALLBACK_ALLOWANCE * 100),
  }
}

// GET /api/v1/virtual-office/agents/[agentId]/limits: the agent's monthly limit, fallback model and spend so far.
// PUT: set them (owners and admins). A null monthlyBudgetUsd removes the limit; a null fallbackModel removes the fallback.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx, params) {
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    try {
      if (!(await agentExists(ctx.orgId, agentId))) return notFound('That AI Employee no longer exists.')
      return ok(await snapshot(ctx.orgId, agentId))
    } catch {
      return serverError('The spending limit could not be loaded')
    }
  },

  async PUT(req, ctx, params) {
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only owners and admins can change spending limits.')
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const rawBudget = body.monthlyBudgetUsd
    if (rawBudget !== null && (typeof rawBudget !== 'number' || !Number.isFinite(rawBudget) || rawBudget < 0 || rawBudget > MAX_BUDGET_USD)) {
      return badRequest(`monthlyBudgetUsd must be a number from 0 to ${MAX_BUDGET_USD}, or null for no limit`)
    }
    const rawFallback = body.fallbackModel
    if (rawFallback !== null && (typeof rawFallback !== 'string' || !rawFallback.trim())) return badRequest('fallbackModel must be a model name, or null for none')
    try {
      await writeAgentLimits(ctx.orgId, agentId, {
        monthlyBudgetMicrousd: rawBudget === null ? null : usdToMicrousd(rawBudget as number),
        fallbackModel: rawFallback === null ? null : String(rawFallback).trim(),
      })
      return ok(await snapshot(ctx.orgId, agentId))
    } catch (error) {
      if (error instanceof AgentLimitError) return badRequest(error.message)
      return serverError('The spending limit could not be saved')
    }
  },
})
