import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import fs from 'node:fs'

type Row = Record<string, any>
const original = (supabaseAdmin as any).from
let server: ReturnType<typeof Bun.serve>
let sign: (userId: string) => Promise<string>
const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ keys: [jwk] }) })
  const base = `http://127.0.0.1:${server.port}`
  process.env.NEXT_PUBLIC_SUPABASE_URL = base
  sign = (id) => new SignJWT({ email: `${id}@example.com` }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setSubject(id).setIssuer(`${base}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('10m').sign(privateKey)
})
afterEach(() => { ;(supabaseAdmin as any).from = original })
afterAll(() => {
  server?.stop(true)
  if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl
})

// In-memory stand-in: eq, in, gte, select count, and update that really changes the rows.
function makeDb(tables: Record<string, Row[]>) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let countMode = false, head = false, patch: Row | null = null
    const run = () => {
      const hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      if (patch) { for (const r of hit) Object.assign(r, patch); return { data: null, error: null } }
      return { data: head ? null : hit, error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      in(f: string, v: unknown[]) { filters.push(r => v.includes(r[f])); return b },
      order() { return b },
      gte(f: string, v: string) { filters.push(r => String(r[f]) >= v); return b },
      gt(f: string, v: string) { filters.push(r => String(r[f]) > v); return b },
      is(f: string, v: unknown) { filters.push(r => (r[f] ?? null) === v); return b },
      update(p: Row) { patch = p; return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}


const usage = async (org: Row, rpc: (name: string, args: Row) => unknown, executions = 7) => {
  ;(supabaseAdmin as any).from = makeDb({
    profiles: [{ id: 'u1', org_id: 'o1', email: 'u1@example.com' }],
    organization_members: [{ id: 'm1', org_id: 'o1', user_id: 'u1', role: 'member', status: 'active', email: 'u1@example.com' }],
    organizations: [{ id: 'o1', ...org }],
    projects: [{ id: 'p1', org_id: 'o1' }],
    executions: Array.from({ length: executions }, (_, i) => ({ id: `e${i}`, project_id: 'p1', created_at: new Date().toISOString() })),
  })
  ;(supabaseAdmin as any).rpc = async (name: string, args: Row) => rpc(name, args)
  const mod = await import('@/app/api/v1/billing/usage/route')
  const res: Response = await (mod as any).GET(new NextRequest('https://app.test/api/v1/billing/usage', { headers: { authorization: `Bearer ${await sign('u1')}` } }), { params: Promise.resolve({}) } as any)
  return { status: res.status, body: await res.json() }
}
const originalRpc = (supabaseAdmin as any).rpc
afterEach(() => { ;(supabaseAdmin as any).rpc = originalRpc })

describe('billing usage endpoint', () => {
  it('reports AI tokens used this month next to the cap, for any member', async () => {
    const r = await usage({ plan: 'free', subscription_status: null }, name => (name === 'get_ai_month_usage' ? { data: 41_000, error: null } : { data: null, error: null }))
    expect(r.status).toBe(200)
    expect(r.body.data.usage).toMatchObject({ aiTokensThisMonth: 41_000, maxAiTokensPerMonth: 50_000, executionsThisMonth: 7 })
  })
  it('shows usage for a plan without a cap too, and says null when it cannot be read', async () => {
    const enterprise = await usage({ plan: 'enterprise', subscription_status: null }, () => ({ data: 123_456, error: null }))
    expect(enterprise.body.data.usage).toMatchObject({ aiTokensThisMonth: 123_456, maxAiTokensPerMonth: null })
    const broken = await usage({ plan: 'free', subscription_status: null }, () => ({ data: null, error: { message: 'no such function' } }))
    expect(broken.status).toBe(200)
    expect(broken.body.data.usage.aiTokensThisMonth).toBeNull()
    const thrown = await usage({ plan: 'free', subscription_status: null }, () => { throw new Error('boom') })
    expect(thrown.body.data.usage.aiTokensThisMonth).toBeNull()
  })
  it('uses the effective plan, so a lapsed Pro organization shows the Free cap', async () => {
    const r = await usage({ plan: 'pro', subscription_status: 'cancelled', current_period_end: new Date(Date.now() - 10 * 86_400_000).toISOString() }, () => ({ data: 1, error: null }))
    expect(r.body.data.plan).toBe('free')
    expect(r.body.data.usage.maxAiTokensPerMonth).toBe(50_000)
  })
})

describe('the Billing page is reachable', () => {
  const read = (p: string) => fs.readFileSync(p, 'utf8')
  it('is a real view, shown in the app, titled in the header', () => {
    expect(read('src/lib/types.ts')).toContain("| 'billing'")
    const shell = read('src/components/layout/app-shell.tsx')
    expect(shell).toContain("import('@/components/settings/billing-page')")
    expect(shell).toContain("case 'billing': return <BillingPage />")
    expect(read('src/components/layout/header.tsx')).toContain("'billing': 'Billing'")
  })
  it('Settings and Upgrade both link to it', () => {
    expect(read('src/components/settings/org-settings-page.tsx')).toContain("navigate('billing')")
    expect(read('src/components/settings/upgrade-page.tsx')).toContain("navigate('billing')")
  })
  it('the page shows the AI token bar and the used-up message', () => {
    const page = read('src/components/settings/billing-page.tsx')
    for (const part of ['aiTokensThisMonth', 'data-testid="ai-usage"', 'data-testid="ai-usage-full"', "t('billing.notAvailable')"]) expect(page).toContain(part)
  })
})

describe('coming back from Paystack', () => {
  const read = (p: string) => fs.readFileSync(p, 'utf8')
  it('the return address exists in this app, and opens the Billing page', () => {
    const initiate = read('src/app/api/v1/billing/paystack/initiate/route.ts')
    expect(initiate).toContain('/app?billing=return&ref=')
    expect(initiate).not.toContain('/settings/billing')
    const shell = read('src/components/layout/app-shell.tsx')
    expect(shell).toContain("get('billing') === 'return'")
    expect(shell).toContain('<BillingReturn />')
  })
  it('the page says it is confirming, then thanks, and gives up politely after 10 looks', () => {
    const page = read('src/components/settings/billing-page.tsx')
    for (const part of ['data-testid="billing-return"', 'We are confirming your payment', 'Your plan is now active', 'checks >= 10']) expect(page).toContain(part)
  })
})
