// ===== Virtual Office — what each AI Employee and desk has cost (pure, client-safe) =====
//
// Spend is counted per AI Employee per calendar month (UTC) in millionths of a US dollar. This builds the
// report the Spend tab shows: this month against each employee's limit, plus the last few months.
// An employee that has left the office keeps its past spend in the report so totals stay honest.

import { monthStartUtc } from './agent-limit-rules'

/** How many calendar months the report covers, counting the current one. */
export const SPEND_REPORT_MONTHS = 6
/** At or above this share of the limit an employee is shown as near its limit. */
export const NEAR_LIMIT_SHARE = 0.8

const MICRO = 1_000_000

export type SpendState = 'no_limit' | 'ok' | 'near' | 'over'

export interface SpendAgentInput {
  id: string
  name: string
  role: string
  status: string
  model: string
  deskCode: string | null
}

export interface SpendRowInput {
  agentId: string
  monthStart: string
  costMicrousd: number
  calls: number
}

export interface SpendMonth { monthStart: string; spentUsd: number; calls: number }

export interface SpendAgentReport {
  agentId: string
  name: string
  role: string
  status: string
  model: string
  deskCode: string | null
  budgetUsd: number | null
  spentUsd: number
  calls: number
  percentUsed: number | null
  state: SpendState
  history: SpendMonth[]
}

export interface SpendReport {
  monthStart: string
  months: string[]
  totals: { spentUsd: number; calls: number; budgetedUsd: number; employeesOverLimit: number; employeesNearLimit: number }
  agents: SpendAgentReport[]
}

/** Dollars to four decimals, so a call that cost a fraction of a cent still shows. */
export function microToUsd4(microusd: number): number {
  return Math.round((microusd / MICRO) * 10_000) / 10_000
}

/** The month starts the report covers, oldest first, ending with the month of `now`. */
export function reportMonths(now: Date = new Date(), count: number = SPEND_REPORT_MONTHS): string[] {
  const months: string[] = []
  for (let back = count - 1; back >= 0; back -= 1) {
    months.push(monthStartUtc(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))))
  }
  return months
}

export function spendState(spentMicrousd: number, budgetMicrousd: number | null): SpendState {
  if (budgetMicrousd === null) return 'no_limit'
  if (budgetMicrousd === 0) return spentMicrousd > 0 ? 'over' : 'ok'
  const share = spentMicrousd / budgetMicrousd
  if (share >= 1) return 'over'
  if (share >= NEAR_LIMIT_SHARE) return 'near'
  return 'ok'
}

export function buildSpendReport(input: {
  agents: SpendAgentInput[]
  budgets: Map<string, number | null>
  rows: SpendRowInput[]
  now?: Date
}): SpendReport {
  const months = reportMonths(input.now)
  const currentMonth = months[months.length - 1]
  const inWindow = new Set(months)
  const byAgent = new Map<string, Map<string, { cost: number; calls: number }>>()
  for (const row of input.rows) {
    if (!inWindow.has(row.monthStart)) continue
    const cost = Number(row.costMicrousd)
    const calls = Number(row.calls)
    if (!Number.isFinite(cost) || !Number.isFinite(calls) || cost < 0 || calls < 0) continue
    const perMonth = byAgent.get(row.agentId) ?? new Map<string, { cost: number; calls: number }>()
    const previous = perMonth.get(row.monthStart) ?? { cost: 0, calls: 0 }
    perMonth.set(row.monthStart, { cost: previous.cost + cost, calls: previous.calls + calls })
    byAgent.set(row.agentId, perMonth)
  }

  const reports: SpendAgentReport[] = []
  let totalCost = 0
  let totalCalls = 0
  let budgeted = 0
  let over = 0
  let near = 0
  for (const agent of input.agents) {
    const perMonth = byAgent.get(agent.id)
    const hasSpend = Boolean(perMonth && [...perMonth.values()].some(month => month.cost > 0 || month.calls > 0))
    if (agent.status !== 'ACTIVE' && !hasSpend) continue
    const history = months.map(monthStart => {
      const month = perMonth?.get(monthStart)
      return { monthStart, spentUsd: microToUsd4(month?.cost ?? 0), calls: month?.calls ?? 0 }
    })
    const current = perMonth?.get(currentMonth) ?? { cost: 0, calls: 0 }
    const budget = input.budgets.get(agent.id) ?? null
    const state = spendState(current.cost, budget)
    totalCost += current.cost
    totalCalls += current.calls
    if (budget !== null && agent.status === 'ACTIVE') budgeted += budget
    if (state === 'over') over += 1
    if (state === 'near') near += 1
    reports.push({
      agentId: agent.id,
      name: agent.name,
      role: agent.role,
      status: agent.status,
      model: agent.model,
      deskCode: agent.deskCode,
      budgetUsd: budget === null ? null : microToUsd4(budget),
      spentUsd: microToUsd4(current.cost),
      calls: current.calls,
      percentUsed: budget === null || budget === 0 ? null : Math.round((current.cost / budget) * 1000) / 10,
      state,
      history,
    })
  }
  reports.sort((a, b) => b.spentUsd - a.spentUsd || a.name.localeCompare(b.name))
  return {
    monthStart: currentMonth,
    months,
    totals: {
      spentUsd: microToUsd4(totalCost),
      calls: totalCalls,
      budgetedUsd: microToUsd4(budgeted),
      employeesOverLimit: over,
      employeesNearLimit: near,
    },
    agents: reports,
  }
}
