import { afterEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { peekAiBudgetRemaining } from '@/services/ai-budget'

const original = (supabaseAdmin as any).rpc
afterEach(() => { (supabaseAdmin as any).rpc = original })
const fake = (result: unknown) => { const calls: unknown[] = []; (supabaseAdmin as any).rpc = async (name: string, args: unknown) => { calls.push([name, args]); return result }; return calls }

describe('peekAiBudgetRemaining', () => {
  test('reads the usage summary without reserving anything', async () => {
    const calls = fake({ data: [{ daily_token_limit: '1000', used_tokens: '250', remaining_tokens: '750' }], error: null })
    expect(await peekAiBudgetRemaining('org-a')).toEqual({ dailyLimit: 1000, usedTokens: 250, remainingTokens: 750 })
    expect(calls).toEqual([['get_ai_budget_usage', { p_org_id: 'org-a' }]])
  })
  test('fails closed when the summary is unavailable or invalid', async () => {
    fake({ data: null, error: { message: 'down' } })
    await expect(peekAiBudgetRemaining('o')).rejects.toThrow('unavailable')
    fake({ data: [{ daily_token_limit: 'x' }], error: null })
    await expect(peekAiBudgetRemaining('o')).rejects.toThrow('invalid')
  })
})
