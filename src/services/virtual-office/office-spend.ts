// ===== Virtual Office — read what the office's AI Employees have cost (server) =====

import { supabaseAdmin } from '@/lib/db'
import { buildSpendReport, reportMonths, type SpendAgentInput, type SpendReport, type SpendRowInput } from './office-spend-rules'

type Row = Record<string, unknown>

/** The spend report for one organization: this month against each limit, plus the last months. Read-only. */
export async function readOfficeSpendReport(orgId: string, now: Date = new Date()): Promise<SpendReport> {
  const months = reportMonths(now)
  const [agentsResult, limitsResult, spendResult] = await Promise.all([
    supabaseAdmin.from('virtual_office_agents').select('id,name,role,model,status,assigned_desk_id').eq('org_id', orgId),
    supabaseAdmin.from('office_agent_limits').select('agent_id,monthly_budget_microusd').eq('org_id', orgId),
    supabaseAdmin.from('office_agent_spend').select('agent_id,month_start,cost_microusd,calls').eq('org_id', orgId).gte('month_start', months[0]),
  ])
  if (agentsResult.error) throw new Error(`Office employees could not be read: ${agentsResult.error.message}`)
  if (limitsResult.error) throw new Error(`Spending limits could not be read: ${limitsResult.error.message}`)
  if (spendResult.error) throw new Error(`Office spend could not be read: ${spendResult.error.message}`)

  const agentRows = (agentsResult.data || []) as Row[]
  const deskIds = [...new Set(agentRows.map(row => row.assigned_desk_id).filter((id): id is string => typeof id === 'string' && id.length > 0))]
  const deskCodes = new Map<string, string>()
  if (deskIds.length > 0) {
    const desks = await supabaseAdmin.from('virtual_office_desks').select('id,desk_code').eq('org_id', orgId).in('id', deskIds)
    if (desks.error) throw new Error(`Office desks could not be read: ${desks.error.message}`)
    for (const desk of (desks.data || []) as Row[]) deskCodes.set(String(desk.id), String(desk.desk_code))
  }

  const agents: SpendAgentInput[] = agentRows.map(row => ({
    id: String(row.id),
    name: String(row.name),
    role: String(row.role),
    model: String(row.model),
    status: String(row.status),
    deskCode: typeof row.assigned_desk_id === 'string' ? deskCodes.get(row.assigned_desk_id) ?? null : null,
  }))
  const budgets = new Map<string, number | null>()
  for (const row of (limitsResult.data || []) as Row[]) {
    budgets.set(String(row.agent_id), row.monthly_budget_microusd == null ? null : Number(row.monthly_budget_microusd))
  }
  const rows: SpendRowInput[] = ((spendResult.data || []) as Row[]).map(row => ({
    agentId: String(row.agent_id),
    monthStart: String(row.month_start).slice(0, 10),
    costMicrousd: Number(row.cost_microusd),
    calls: Number(row.calls),
  }))
  return buildSpendReport({ agents, budgets, rows, now })
}
