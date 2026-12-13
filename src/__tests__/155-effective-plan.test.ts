import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import { checkPlanLimit, getEffectivePlan, resolveEffectivePlan, resolveGrace, GRACE_DAYS, restorePlanPausedWorkflows } from '@/lib/plan-limits'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { canUseTemplate } from '@/lib/template-plans'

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
      gte(f: string, v: string) { filters.push(r => String(r[f]) >= v); return b },
      gt(f: string, v: string) { filters.push(r => String(r[f]) > v); return b },
      is(f: string, v: unknown) { filters.push(r => (r[f] ?? null) === v); return b },
      update(p: Row) { patch = p; return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      order() { return b },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

const DAY = 86_400_000
const future = () => new Date(Date.now() + 5 * DAY).toISOString()
const past = () => new Date(Date.now() - 5 * DAY).toISOString()
const longPast = () => new Date(Date.now() - 10 * DAY).toISOString()

describe('resolveEffectivePlan', () => {
  const plan = (subscriptionStatus: any, currentPeriodEnd: string | null) => resolveEffectivePlan({ plan: 'pro', subscriptionStatus, currentPeriodEnd })
  it('honors a plan set by hand and an active subscription', () => {
    expect(plan(null, null)).toBe('pro')
    expect(plan('active', null)).toBe('pro')
  })
  it('keeps a cancelled or past-due plan through the paid period and the grace window, then Free', () => {
    expect(plan('cancelled', future())).toBe('pro')
    expect(plan('cancelled', past())).toBe('pro')
    expect(plan('cancelled', longPast())).toBe('free')
    expect(plan('past_due', future())).toBe('pro')
    expect(plan('past_due', past())).toBe('pro')
    expect(plan('past_due', longPast())).toBe('free')
    expect(plan('expired', past())).toBe('pro')
    expect(plan('expired', longPast())).toBe('free')
    expect(plan('expired', null)).toBe('free')
    expect(plan('cancelled', null)).toBe('free')
    expect(plan('cancelled', 'not a date')).toBe('free')
  })
  it('expired with a period end still ahead, or an unknown status, is Free', () => {
    expect(plan('expired', future())).toBe('free')
    expect(plan('weird', future())).toBe('free')
  })
  it('Free stays Free', () => {
    expect(resolveEffectivePlan({ plan: 'free', subscriptionStatus: 'active', currentPeriodEnd: future() })).toBe('free')
  })
})

describe('getEffectivePlan', () => {
  it('writes a lapsed plan back to Free, and leaves other organizations alone', async () => {
    const orgs: Row[] = [
      { id: 'lapsed', plan: 'pro', subscription_status: 'cancelled', current_period_end: longPast() },
      { id: 'paid', plan: 'pro', subscription_status: 'cancelled', current_period_end: future() },
      { id: 'hand', plan: 'pro', subscription_status: null, current_period_end: null },
    ]
    ;(supabaseAdmin as any).from = makeDb({ organizations: orgs })
    expect((await getEffectivePlan('lapsed')).plan).toBe('free')
    expect((await getEffectivePlan('paid')).plan).toBe('pro')
    expect((await getEffectivePlan('hand')).plan).toBe('pro')
    expect(orgs.map(o => o.plan)).toEqual(['free', 'pro', 'pro'])
  })
})

describe('run limit follows the effective plan', () => {
  const runs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `e${i}`, project_id: 'p1', created_at: new Date().toISOString() }))
  const world = (org: Row, executions: number) => { ;(supabaseAdmin as any).from = makeDb({ organizations: [{ id: 'o1', ...org }], projects: [{ id: 'p1', org_id: 'o1' }], executions: runs(executions) }) }
  it('a hand-set Pro organization gets Pro limits', async () => {
    world({ plan: 'pro', subscription_status: null }, 150)
    const r = await checkPlanLimit('o1')
    expect(r.allowed).toBe(true)
    expect(r.plan).toBe('pro')
  })
  it('Free is stopped at its monthly cap and a lapsed Pro organization drops to it', async () => {
    world({ plan: 'free', subscription_status: null }, 100)
    expect((await checkPlanLimit('o1')).allowed).toBe(false)
    world({ plan: 'pro', subscription_status: 'cancelled', current_period_end: longPast() }, 100)
    const r = await checkPlanLimit('o1')
    expect(r.allowed).toBe(false)
    expect(r.plan).toBe('free')
  })
})

const call = async (path: 'billing' | 'template', role: string, org: Row, id?: string) => {
  ;(supabaseAdmin as any).from = makeDb({
    profiles: [{ id: 'u1', org_id: 'o1', email: 'u1@example.com' }],
    organization_members: [{ id: 'm1', org_id: 'o1', user_id: 'u1', role, status: 'active', email: 'u1@example.com' }],
    organizations: [{ id: 'o1', ...org }],
  })
  const headers = { authorization: `Bearer ${await sign('u1')}`, 'content-type': 'application/json' }
  if (path === 'billing') {
    const mod = await import('@/app/api/v1/billing/paystack/initiate/route')
    const res: Response = await (mod as any).POST(new NextRequest('https://app.test/api/v1/billing/paystack/initiate', { method: 'POST', headers, body: JSON.stringify({ plan: 'pro' }) }), { params: Promise.resolve({}) } as any)
    return { status: res.status, body: await res.json() }
  }
  const mod = await import('@/app/api/v1/builtin-templates/[id]/route')
  const res: Response = await (mod as any).GET(new NextRequest(`https://app.test/api/v1/builtin-templates/${id}`, { headers }), { params: Promise.resolve({ id }) } as any)
  return { status: res.status, body: await res.json() }
}

describe('who can start a payment', () => {
  it('a plain member is refused with a plain sentence; owners and admins get past the check', async () => {
    const member = await call('billing', 'member', { plan: 'free' })
    expect(member.status).toBe(403)
    expect(member.body.error).toContain('owner or admin')
    for (const role of ['owner', 'admin']) expect((await call('billing', role, { plan: 'free' })).status).not.toBe(403)
  })
})

describe('premium template gate uses the effective plan', () => {
  const locked = WORKFLOW_TEMPLATES.find(t => !canUseTemplate('free', t))!
  it('a hand-set Pro organization can open a premium template', async () => {
    expect((await call('template', 'owner', { plan: 'pro', subscription_status: null }, locked.id)).status).toBe(200)
  })
  it('a Pro organization whose cancelled plan has run out is locked again', async () => {
    const r = await call('template', 'owner', { plan: 'pro', subscription_status: 'cancelled', current_period_end: longPast() }, locked.id)
    expect(r.status).toBe(403)
    expect(r.body.code).toBe('UPGRADE_REQUIRED')
  })
  it('a cancelled plan still inside its paid period keeps access', async () => {
    expect((await call('template', 'owner', { plan: 'pro', subscription_status: 'cancelled', current_period_end: future() }, locked.id)).status).toBe(200)
  })
})

describe('grace window', () => {
  const at = (daysAgo: number, hours = 0) => new Date(Date.now() - daysAgo * DAY - hours * 3_600_000).toISOString()
  const g = (end: string | null, status: any = 'cancelled') => resolveGrace({ subscriptionStatus: status, currentPeriodEnd: end })
  it('is seven days and starts when the paid period ends', () => {
    expect(GRACE_DAYS).toBe(7)
    expect(g(future()).inGrace).toBe(false)
    expect(g(at(0, 1)).inGrace).toBe(true)
    expect(g(at(6.5)).inGrace).toBe(true)
    expect(g(at(7.5)).inGrace).toBe(false)
    expect(g(null).inGrace).toBe(false)
    expect(g(at(1), 'active').inGrace).toBe(false)
  })
  it('reports days left and the day 0, 3 and 6 reminder stages', () => {
    expect(g(at(0, 1)).reminderStage).toBe(0)
    expect(g(at(1.5)).reminderStage).toBe(null)
    expect(g(at(3.2)).reminderStage).toBe(3)
    expect(g(at(6.2)).reminderStage).toBe(6)
    expect(g(at(6.2)).daysLeft).toBe(1)
    expect(g(at(0, 1)).daysLeft).toBe(7)
  })
})

describe('downgrade pauses, never deletes, and an upgrade restores', () => {
  const wf = (n: number, extra: Row = {}) => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, project_id: 'p1', is_active: true, is_valid: true, paused_by_plan: false, ...extra }))
  it('pauses workflows above the Free limit once grace has ended', async () => {
    const workflows = wf(5)
    const orgs: Row[] = [{ id: 'o1', plan: 'pro', subscription_status: 'cancelled', current_period_end: longPast() }]
    ;(supabaseAdmin as any).from = makeDb({ organizations: orgs, projects: [{ id: 'p1', org_id: 'o1' }], workflows })
    expect((await getEffectivePlan('o1')).plan).toBe('free')
    expect(workflows).toHaveLength(5)
    expect(workflows.filter(w => w.is_active)).toHaveLength(3)
    expect(workflows.filter(w => w.paused_by_plan)).toHaveLength(2)
  })
  it('touches nothing during grace', async () => {
    const workflows = wf(5)
    const orgs: Row[] = [{ id: 'o1', plan: 'pro', subscription_status: 'past_due', current_period_end: past() }]
    ;(supabaseAdmin as any).from = makeDb({ organizations: orgs, projects: [{ id: 'p1', org_id: 'o1' }], workflows })
    const r = await getEffectivePlan('o1')
    expect(r.plan).toBe('pro')
    expect(r.grace.inGrace).toBe(true)
    expect(workflows.every(w => w.is_active)).toBe(true)
  })
  it('restores only plan-paused workflows after an upgrade, never ones the user turned off', async () => {
    const workflows = [
      { id: 'a', project_id: 'p1', is_active: false, is_valid: true, paused_by_plan: true },
      { id: 'b', project_id: 'p1', is_active: false, is_valid: true, paused_by_plan: false },
      { id: 'c', project_id: 'p1', is_active: true, is_valid: true, paused_by_plan: false },
    ]
    ;(supabaseAdmin as any).from = makeDb({ projects: [{ id: 'p1', org_id: 'o1' }], workflows })
    expect(await restorePlanPausedWorkflows('o1', 'pro')).toBe(1)
    expect(workflows.map(w => w.is_active)).toEqual([true, false, true])
    expect(workflows[0].paused_by_plan).toBe(false)
  })
})
