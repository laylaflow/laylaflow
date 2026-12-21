import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildSpendReport, microToUsd4, reportMonths, spendState, SPEND_REPORT_MONTHS } from '@/services/virtual-office/office-spend-rules'
import { usdToMicrousd } from '@/services/virtual-office/agent-limit-rules'

const NOW = new Date(Date.UTC(2026, 11, 21, 7, 0, 0))
const agent = (id: string, name: string, over: Partial<{ status: string; deskCode: string | null }> = {}) =>
  ({ id, name, role: 'Support', model: 'glm-4.6', status: over.status ?? 'ACTIVE', deskCode: over.deskCode === undefined ? 'DESK-01' : over.deskCode })

describe('the months the report covers', () => {
  it('ends with the current month, oldest first, across a year boundary', () => {
    expect(SPEND_REPORT_MONTHS).toBe(6)
    expect(reportMonths(NOW)).toEqual(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'])
    expect(reportMonths(new Date(Date.UTC(2027, 1, 3)))).toEqual(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01'])
  })
})

describe('limit state matches the spending limit rules', () => {
  it('has no state to speak of without a limit, and flags near and over', () => {
    const budget = usdToMicrousd(10)
    expect(spendState(999_999_999, null)).toBe('no_limit')
    expect(spendState(usdToMicrousd(7.99), budget)).toBe('ok')
    expect(spendState(usdToMicrousd(8), budget)).toBe('near')
    expect(spendState(usdToMicrousd(9.99), budget)).toBe('near')
    expect(spendState(budget, budget)).toBe('over')
    expect(spendState(0, 0)).toBe('ok')
    expect(spendState(1, 0)).toBe('over')
  })
  it('keeps fractions of a cent', () => {
    expect(microToUsd4(1_234)).toBe(0.0012)
    expect(microToUsd4(0)).toBe(0)
  })
})

describe('the spend report', () => {
  const budgets = new Map<string, number | null>([['a1', usdToMicrousd(10)], ['a2', null]])
  const report = buildSpendReport({
    now: NOW,
    agents: [agent('a1', 'Maya'), agent('a2', 'Ben', { deskCode: null }), agent('a3', 'Idle'), agent('a4', 'Gone', { status: 'OFFBOARDED', deskCode: null }), agent('a5', 'Never', { status: 'OFFBOARDED', deskCode: null })],
    budgets,
    rows: [
      { agentId: 'a1', monthStart: '2026-12-01', costMicrousd: usdToMicrousd(8.5), calls: 40 },
      { agentId: 'a1', monthStart: '2026-11-01', costMicrousd: usdToMicrousd(3), calls: 12 },
      { agentId: 'a2', monthStart: '2026-12-01', costMicrousd: usdToMicrousd(2), calls: 5 },
      { agentId: 'a4', monthStart: '2026-10-01', costMicrousd: usdToMicrousd(4), calls: 9 },
      { agentId: 'a1', monthStart: '2025-01-01', costMicrousd: usdToMicrousd(999), calls: 999 },
      { agentId: 'a1', monthStart: '2026-12-01', costMicrousd: -5, calls: 1 },
      { agentId: 'a1', monthStart: '2026-12-01', costMicrousd: Number.NaN, calls: 1 },
    ],
  })

  it('totals this month only and ignores months outside the window and bad rows', () => {
    expect(report.monthStart).toBe('2026-12-01')
    expect(report.totals.spentUsd).toBe(10.5)
    expect(report.totals.calls).toBe(45)
    const maya = report.agents.find(a => a.agentId === 'a1')!
    expect(maya.spentUsd).toBe(8.5)
    expect(maya.history.map(m => m.spentUsd)).toEqual([0, 0, 0, 0, 3, 8.5])
  })

  it('shows each employee against its limit and its desk', () => {
    const maya = report.agents.find(a => a.agentId === 'a1')!
    expect(maya).toMatchObject({ budgetUsd: 10, percentUsed: 85, state: 'near', deskCode: 'DESK-01' })
    const ben = report.agents.find(a => a.agentId === 'a2')!
    expect(ben).toMatchObject({ budgetUsd: null, percentUsed: null, state: 'no_limit', deskCode: null })
    expect(report.totals.budgetedUsd).toBe(10)
    expect(report.totals.employeesNearLimit).toBe(1)
    expect(report.totals.employeesOverLimit).toBe(0)
  })

  it('keeps past spend of an employee who left, hides one who never spent, shows idle active ones', () => {
    const ids = report.agents.map(a => a.agentId)
    expect(ids).toContain('a4')
    expect(ids).not.toContain('a5')
    expect(ids).toContain('a3')
    expect(report.agents.find(a => a.agentId === 'a4')!.spentUsd).toBe(0)
    expect(report.agents.find(a => a.agentId === 'a4')!.history[3].spentUsd).toBe(4)
  })

  it('orders the biggest spender first', () => {
    expect(report.agents[0].agentId).toBe('a1')
  })

  it('does not count a limit of someone who left toward the limits total', () => {
    const left = buildSpendReport({ now: NOW, agents: [agent('x', 'Left', { status: 'OFFBOARDED', deskCode: null })], budgets: new Map([['x', usdToMicrousd(50)]]), rows: [{ agentId: 'x', monthStart: '2026-12-01', costMicrousd: 1, calls: 1 }] })
    expect(left.totals.budgetedUsd).toBe(0)
  })
})

describe('the spend route and tab are wired the way the other office views are', () => {
  const route = readFileSync('src/app/api/v1/virtual-office/spend/route.ts', 'utf8')
  const service = readFileSync('src/services/virtual-office/office-spend.ts', 'utf8')
  const page = readFileSync('src/components/office/office-page.tsx', 'utf8')

  it('reads only the signed-in organization and never writes', () => {
    expect(route).toContain('ctx.orgId')
    expect(route).toContain('export const { GET }')
    expect(service.match(/\.eq\('org_id', orgId\)/g)?.length).toBeGreaterThanOrEqual(4)
    expect(service).not.toMatch(/\.(insert|update|upsert|delete)\(/)
  })

  it('shows the Office Spend tab', () => {
    expect(page).toContain("'spend'")
    expect(page).toContain('Office Spend')
    expect(page).toContain('<SpendTab />')
  })
})
