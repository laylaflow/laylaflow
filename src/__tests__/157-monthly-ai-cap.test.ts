import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { reserveAiRunBudget } from '@/services/ai-budget'
import { getAiMonthlyUsage, aiMonthlyMessage } from '@/lib/plan-limits'

type Row = Record<string, any>
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
afterEach(() => { ;(supabaseAdmin as any).from = original.from; ;(supabaseAdmin as any).rpc = original.rpc })

const DAY = 86_400_000
function setup(org: Row, monthUsage: number | { error: string } | 'throw', reservation?: Row) {
  const calls: Array<{ name: string; args: Row }> = []
  ;(supabaseAdmin as any).from = () => {
    const b: any = { select: () => b, eq: () => b, maybeSingle: () => Promise.resolve({ data: { id: 'o1', ...org }, error: null }), single: () => Promise.resolve({ data: { id: 'o1', ...org }, error: null }), update: () => b, then: (res: any) => Promise.resolve({ data: [{ id: 'o1', ...org }], error: null }).then(res) }
    return b
  }
  ;(supabaseAdmin as any).rpc = async (name: string, args: Row) => {
    calls.push({ name, args })
    if (name === 'get_ai_month_usage') {
      if (monthUsage === 'throw') throw new Error('boom')
      return typeof monthUsage === 'number' ? { data: monthUsage, error: null } : { data: null, error: { message: monthUsage.error } }
    }
    if (name === 'reserve_ai_run_budget_with_monthly_cap') {
      const used = typeof monthUsage === 'number' ? monthUsage : 0
      const monthlyLimit = args.p_monthly_limit as number | null
      const result = reservation ?? (monthlyLimit !== null && used + Number(args.p_requested_tokens) > monthlyLimit
        ? { allowed: false, daily_limit: monthlyLimit, used_tokens: used, remaining_tokens: Math.max(0, monthlyLimit - used), monthly_limit_reached: true }
        : { allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990, monthly_limit_reached: false })
      return { data: [result], error: null }
    }
    return { data: null, error: null }
  }
  return calls
}
const names = (calls: Array<{ name: string }>) => calls.map(c => c.name)

describe('monthly AI token cap', () => {
  it('refuses a Free organization that would go past 50,000 this month, in plain words, without creating a reservation', async () => {
    const calls = setup({ plan: 'free', subscription_status: null }, 49_000, { allowed: false, daily_limit: 50_000, used_tokens: 49_000, remaining_tokens: 1_000, monthly_limit_reached: true })
    const r = await reserveAiRunBudget('o1', 'run-1', 2_000)
    expect(r).toMatchObject({ allowed: false, reason: 'monthly_plan', daily_limit: 50_000, used_tokens: 49_000, remaining_tokens: 1_000 })
    expect(r.message).toBe('Your Free plan includes 50,000 AI tokens a month and 49,000 are used or reserved. Upgrade for more, or wait until the 1st of next month.')
    expect(names(calls)).toContain('reserve_ai_run_budget_with_monthly_cap')
  })
  it('passes the trusted plan cap and UTC month boundary to the atomic reservation', async () => {
    const calls = setup({ plan: 'free', subscription_status: null }, 10_000)
    const r = await reserveAiRunBudget('o1', 'run-1', 2_000)
    expect(r.allowed).toBe(true)
    expect(r.reason).toBeUndefined()
    expect(names(calls)).toEqual(['reserve_ai_run_budget_with_monthly_cap'])
    expect(calls[1].args.p_monthly_limit).toBe(50_000)
    expect(new Date(String(calls[1].args.p_month_start)).getUTCDate()).toBe(1)
    const since = new Date(String(calls[0].args.p_since))
    expect(since.getUTCDate()).toBe(1)
    expect(since.getTime()).toBeLessThanOrEqual(Date.now())
  })
  it('a hand-set Pro organization gets Pro\'s 2,000,000; a lapsed one drops to Free; Enterprise has no cap and no lookup', async () => {
    setup({ plan: 'pro', subscription_status: null }, 1_000_000)
    expect((await reserveAiRunBudget('o1', 'r', 5_000)).allowed).toBe(true)
    setup({ plan: 'pro', subscription_status: 'cancelled', current_period_end: new Date(Date.now() - 10 * DAY).toISOString() }, 49_000)
    expect((await reserveAiRunBudget('o1', 'r', 5_000)).reason).toBe('monthly_plan')
    const calls = setup({ plan: 'enterprise', subscription_status: null }, 999_999_999)
    expect((await reserveAiRunBudget('o1', 'r', 5_000)).allowed).toBe(true)
    expect(names(calls)).not.toContain('get_ai_month_usage')
    expect(names(calls)).toContain('reserve_ai_run_budget_with_monthly_cap')
    expect(calls[0].args.p_monthly_limit).toBeNull()
  })
  it('enforces the monthly cap through the atomic reservation without a separate usage read', async () => {
    for (const failure of [{ error: 'function does not exist' }, 'throw'] as const) {
      const calls = setup({ plan: 'free', subscription_status: null }, failure)
      expect((await reserveAiRunBudget('o1', 'r', 2_000)).allowed).toBe(true)
      expect(names(calls)).toEqual(['reserve_ai_run_budget_with_monthly_cap'])\n      expect(calls[0].args.p_monthly_limit).toBe(50_000)
    }
  })
  it('reports remaining tokens and no cap when there is none', async () => {
    setup({ plan: 'free', subscription_status: null }, 20_000)
    expect(await getAiMonthlyUsage('o1')).toMatchObject({ plan: 'free', max: 50_000, used: 20_000, remaining: 30_000 })
    setup({ plan: 'free', subscription_status: null }, 80_000)
    expect((await getAiMonthlyUsage('o1')).remaining).toBe(0)
    expect(aiMonthlyMessage({ plan: 'pro', max: 2_000_000, used: 1_999_000, remaining: 1_000 })).toContain('Your Pro plan includes 2,000,000')
  })
})

describe('wiring', () => {
  const read = (p: string) => fs.readFileSync(p, 'utf8')
  it('the database function the code calls is in a migration, with the same accounting as the daily budget', () => {
    const sql = read('supabase/migrations/0099_ai_month_usage.sql')
    expect(sql).toContain('function public.get_ai_month_usage(p_org_id text, p_since timestamptz)')
    expect(sql).toContain("case when r.status = 'completed' then coalesce(r.actual_tokens, 0) else r.reserved_tokens end")
    expect(sql).toContain('grant execute on function public.get_ai_month_usage(text, timestamptz) to service_role')
    expect(read('src/lib/plan-limits.ts')).toContain("rpc('get_ai_month_usage'")
    const reservation = read('src/services/ai-budget.ts')
    expect(reservation).toContain("rpc('reserve_ai_run_budget_with_monthly_cap'")
    expect(reservation).not.toContain('getAiMonthlyUsage(orgId')
    expect(reservation).toContain('p_monthly_limit: monthlyLimit')
    expect(reservation).toContain('p_month_start: monthStart')
  })
  it('every place that refuses a reservation uses the plain monthly message when it is set', () => {
    for (const f of [
      'src/app/api/v1/ai/workflows/explain/route.ts', 'src/app/api/v1/ai/workflows/generate/route.ts', 'src/app/api/v1/ai/executions/debug/route.ts',
      'src/app/api/v1/knowledge-base/route.ts', 'src/app/api/v1/ai/rag/query/route.ts', 'src/app/api/v1/ai/agent/run/route.ts',
      'src/services/integration-manager.ts', 'src/services/node-executors/integrations.ts', 'src/services/execution-engine.ts',
    ]) expect(read(f), f).toContain('.message ??')
  })
  it('a for-each AI step checks the monthly cap for the whole list before running anything', () => {
    const engine = read('src/services/execution-engine.ts')
    const precheck = engine.indexOf('getAiMonthlyUsage(executionOrgId)')
    expect(precheck).toBeGreaterThan(-1)
    expect(precheck).toBeGreaterThan(engine.indexOf('peekAiBudgetRemaining(executionOrgId)'))
    expect(engine).toContain("code: 'AI_PLAN_LIMIT_REACHED'")
  })
})
