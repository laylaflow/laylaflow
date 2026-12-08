import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  AGENT_BUDGET_REACHED_CODE, decideAgentBudget, FALLBACK_ALLOWANCE, microusdToUsd, monthStartUtc, usdToMicrousd,
} from '@/services/virtual-office/agent-limit-rules'

const runner = readFileSync('src/services/virtual-office/desk-agent-runner.ts', 'utf8')
const chat = readFileSync('src/services/virtual-office/agent-chat.ts', 'utf8')
const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
const route = readFileSync('src/app/api/v1/virtual-office/agents/[agentId]/limits/route.ts', 'utf8')
const migration = readFileSync('supabase/migrations/0216_office_agent_limits.sql', 'utf8')
const inspector = readFileSync('src/components/office/floor/desk-inspector.tsx', 'utf8')

const budget = usdToMicrousd(10)
const decide = (spentUsd: number, fallbackModel: string | null) =>
  decideAgentBudget({ agentName: 'Maya', budgetMicrousd: budget, spentMicrousd: usdToMicrousd(spentUsd), fallbackModel })

describe('an agent stays inside the monthly limit its owner set', () => {
  it('runs normally with no limit or while under it', () => {
    expect(decideAgentBudget({ agentName: 'Maya', budgetMicrousd: null, spentMicrousd: 9_999_999_999, fallbackModel: null })).toEqual({ action: 'run' })
    expect(decide(0, null)).toEqual({ action: 'run' })
    expect(decide(9.99, 'gemini-3.5-flash-lite')).toEqual({ action: 'run' })
  })

  it('switches to the fallback model at the limit, then stops at 150% of it', () => {
    expect(FALLBACK_ALLOWANCE).toBe(0.5)
    expect(decide(10, 'gemini-3.5-flash-lite')).toEqual({ action: 'fallback', model: 'gemini-3.5-flash-lite' })
    expect(decide(14.99, 'gemini-3.5-flash-lite')).toEqual({ action: 'fallback', model: 'gemini-3.5-flash-lite' })
    const stopped = decide(15, 'gemini-3.5-flash-lite')
    expect(stopped.action).toBe('stop')
    expect(stopped.action === 'stop' && stopped.message).toContain('until next month')
  })

  it('stops at the limit when there is no usable fallback', () => {
    for (const fallback of [null, '', 'glm-4.6']) {
      const result = decide(10, fallback)
      expect(result.action).toBe('stop')
      expect(result.action === 'stop' && result.message).toContain('no fallback model is set')
    }
  })

  it('a limit of zero stops the agent straight away unless a fallback is set', () => {
    expect(decideAgentBudget({ agentName: 'Maya', budgetMicrousd: 0, spentMicrousd: 0, fallbackModel: null }).action).toBe('stop')
    expect(decideAgentBudget({ agentName: 'Maya', budgetMicrousd: 0, spentMicrousd: 0, fallbackModel: 'gpt-4o-mini' }).action).toBe('stop')
  })

  it('keeps money in millionths of a dollar and months in UTC', () => {
    expect(usdToMicrousd(0.000123)).toBe(123)
    expect(microusdToUsd(1_234_567)).toBe(1.23)
    expect(monthStartUtc(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-01')
    expect(monthStartUtc(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01')
  })
})

describe('the limit is wired into every desk call', () => {
  it('both call sites pass the employee so the limit applies', () => {
    expect(chat).toContain('agentId: agent.id')
    expect(engine).toContain('agentId: seated.id')
    expect(chat).toContain('AGENT_BUDGET_REACHED_CODE')
  })

  it('checks the limit before the model is chosen, runs on the fallback, and fails open if the limit cannot be read', () => {
    expect(runner.indexOf('decideAgentBudget(')).toBeGreaterThan(-1)
    expect(runner.indexOf('decideAgentBudget(')).toBeLessThan(runner.indexOf('resolveDeskModel(modelName)'))
    expect(runner).toContain('AGENT_BUDGET_REACHED_CODE')
    expect(runner).toContain('running without it')
    expect(AGENT_BUDGET_REACHED_CODE).toBe('AGENT_BUDGET_REACHED')
  })

  it('counts only calls the provider priced, and only after a successful call', () => {
    expect(runner).toContain("row?.cost_status === 'priced'")
    expect(runner.indexOf('await countAgentSpend(')).toBeGreaterThan(runner.indexOf('if (result.error) return'))
  })
})

describe('limits are owner controlled and kept server side', () => {
  it('only owners and admins can change a limit, and the fallback must be a supported model', () => {
    expect(route).toContain("ctx.role !== 'owner' && ctx.role !== 'admin'")
    expect(readFileSync('src/services/virtual-office/agent-limits.ts', 'utf8')).toContain('deskModelProvider(limits.fallbackModel) === null')
  })

  it('the tables are service role only and spend is added in one statement', () => {
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('revoke all on public.office_agent_limits from anon, authenticated')
    expect(migration).toContain('revoke all on public.office_agent_spend from anon, authenticated')
    expect(migration).toContain('on conflict (agent_id, month_start)')
    expect(migration).toContain('set search_path = public')
  })

  it('the desk inspector shows the limit editor next to the model', () => {
    expect(inspector).toContain('AgentLimitsEditor')
  })
})
