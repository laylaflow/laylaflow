import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// The docs assistant: anyone gets the static help article, only a signed-in person gets an AI
// answer, and that answer goes through the organization's budget.

const tables: Tables = {}
let rpcCalls: Array<{ name: string; args: Row }> = []
let providerCalls = 0
let budgetAllowed = true
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    rpcCalls.push({ name, args })
    if (name === 'reserve_ai_run_budget_with_attribution') {
      if (budgetAllowed) tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, provider: 'openai', model: 'gpt-4o-mini', reserved_tokens: 1000, status: 'reserved', created_at: new Date().toISOString() })
      return { data: [{ allowed: budgetAllowed, daily_limit: 1000, used_tokens: budgetAllowed ? 1 : 1000, remaining_tokens: budgetAllowed ? 999 : 0 }], error: null }
    }
    // The monthly cap reads this first; an unreadable total blocks AI (fail closed).
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    if (name === 'record_ai_run_pending_settlement') return { data: true, error: null }
    if (name === 'finalize_ai_run_cost_v3' || name.startsWith('record_ai_run')) return { data: true, error: null }
    return undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let auth: Awaited<ReturnType<typeof startSessionAuth>>
let POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
const prevKey = process.env.OPENAI_API_KEY
const prevPlatformFlag = process.env.ALLOW_PLATFORM_ENV_CREDENTIALS

beforeAll(async () => {
  process.env.OPENAI_API_KEY = 'sk-test'
  // Platform keys are opt-in for single-tenant deployments; the docs chat route only uses one when this is set.
  process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = 'true'
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!isProviderApiPath(url, '/v1/chat/completions')) return original.fetch(input, init)
    providerCalls++
    return new Response(JSON.stringify({ id: 'c1', choices: [{ message: { content: 'AI says: use the Import button.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  POST = (await import('@/app/api/v1/docs/chat/route')).POST as unknown as typeof POST
})
afterAll(() => {
  auth.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  globalThis.fetch = original.fetch
  if (prevKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevKey
  if (prevPlatformFlag === undefined) delete process.env.ALLOW_PLATFORM_ENV_CREDENTIALS; else process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = prevPlatformFlag
})

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], api_tokens: [], ai_model_policies: [], ai_budget_reservations: [], organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }] })
  rpcCalls = []; providerCalls = 0; budgetAllowed = true
})
async function signIn() {
  const userId = `docs-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: 'org-a', user_id: userId, status: 'active', role: 'member', email: `${userId}@example.com` })
  return { token: await auth.mint(userId), userId }
}
const ask = (question: string, token?: string, ip = '203.0.113.9') => POST(new NextRequest('https://app.test/api/v1/docs/chat', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ question }),
}), { params: Promise.resolve({}) })

describe('POST /api/v1/docs/chat', () => {
  test('an anonymous visitor gets the help article and never reaches the AI provider or the budget', async () => {
    const res = await ask('How do I import a workflow from another workflow tool?', undefined, '203.0.113.10')
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.aiPowered).toBe(false)
    expect(body.answer.length).toBeGreaterThan(20)
    expect(providerCalls).toBe(0)
    expect(rpcCalls.filter(c => c.name.includes('budget'))).toEqual([])
  })

  test('a bad or API-token credential is treated as anonymous, not as an error and not as signed in', async () => {
    const res = await ask('How do I import a workflow from another workflow tool?', 'not-a-real-token', '203.0.113.11')
    expect((await res.json()).aiPowered).toBe(false)
    const apiToken = await ask('How do I import a workflow from another workflow tool?', 'lf_live_doesnotexist', '203.0.113.12')
    expect((await apiToken.json()).aiPowered).toBe(false)
    expect(providerCalls).toBe(0)
  })

  test('a signed-in person gets an AI answer, reserved and settled against their organization', async () => {
    const { token } = await signIn()
    const res = await ask('How do I import a workflow from another workflow tool?', token)
    const body = await res.json()
    expect(body.aiPowered).toBe(true)
    expect(body.answer).toContain('Import button')
    expect(providerCalls).toBe(1)
    const reserve = rpcCalls.find(c => c.name === 'reserve_ai_run_budget_with_attribution')
    expect(reserve?.args.p_org_id).toBe('org-a')
    expect(String(reserve?.args.p_run_id)).toStartWith('docs-chat:')
    expect(rpcCalls.some(c => c.name === 'finalize_ai_run_cost_v3')).toBe(true)
  })

  test('when the organization is out of AI budget the person gets the help article and the provider is not called', async () => {
    const { token } = await signIn()
    budgetAllowed = false
    const body = await (await ask('How do I import a workflow from another workflow tool?', token)).json()
    expect(body.aiPowered).toBe(false)
    expect(body.answer.length).toBeGreaterThan(20)
    expect(typeof body.notice).toBe('string')
    expect(providerCalls).toBe(0)
  })

  test('questions are limited per person, and one person cannot use up another person\'s allowance', async () => {
    const a = await signIn()
    const b = await signIn()
    const statuses: number[] = []
    for (let i = 0; i < 12; i++) statuses.push((await ask('what is a trigger', a.token)).status)
    expect(statuses.slice(0, 10).every(s => s === 200)).toBe(true)
    expect(statuses.slice(10)).toEqual([429, 429])
    expect((await ask('what is a trigger', b.token)).status).toBe(200)
  })

  test('still rejects an empty or oversized question', async () => {
    expect((await ask('   ', undefined, '203.0.113.20')).status).toBe(400)
    expect((await ask('x'.repeat(501), undefined, '203.0.113.21')).status).toBe(400)
  })
})

test('the Ask LaylaFlow AI button is mounted for signed-in pages (not on the canvas, where it would cover the toolbars)', async () => {
  const shell = await Bun.file('src/components/layout/app-shell.tsx').text()
  expect(shell).toContain("import('./docs-chatbot-widget')")
  expect(shell.match(/<DocsChatbotWidget \/>/g)?.length).toBe(1)
  expect(shell.indexOf('<DocsChatbotWidget />')).toBeGreaterThan(shell.indexOf('<Sidebar />'))
})
