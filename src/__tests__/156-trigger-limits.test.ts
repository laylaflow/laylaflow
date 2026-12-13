import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import fs from 'node:fs'
import { checkActiveWorkflowLimit, checkPlanLimitForProject, QuotaVerificationError } from '@/lib/plan-limits'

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


const wfs = (n: number, active = true): Row[] => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, project_id: 'p1', is_active: active }))
const world = (org: Row, active: number, inactive = 0) => {
  ;(supabaseAdmin as any).from = makeDb({
    profiles: [{ id: 'u1', org_id: 'o1', email: 'u1@example.com' }],
    organization_members: [{ id: 'm1', org_id: 'o1', user_id: 'u1', role: 'admin', status: 'active', email: 'u1@example.com' }],
    organizations: [{ id: 'o1', ...org }],
    projects: [{ id: 'p1', org_id: 'o1' }, { id: 'p2', org_id: 'o2' }],
    workflows: [...wfs(active), ...wfs(inactive, false).map((w, i) => ({ ...w, id: `x${i}` })), { id: 'other', project_id: 'p2', is_active: true }],
    executions: [],
  })
}

describe('active workflow limit', () => {
  it('Free may turn on workflows until it has 3 active, counting only its own active ones', async () => {
    world({ plan: 'free' }, 2, 5)
    expect(await checkActiveWorkflowLimit('o1')).toMatchObject({ allowed: true, active: 2, max: 3 })
    world({ plan: 'free' }, 3, 5)
    const r = await checkActiveWorkflowLimit('o1')
    expect(r.allowed).toBe(false)
    expect(r.reason).toContain('3 active workflows')
  })
  it('a hand-set Pro organization gets Pro\'s 50, and Enterprise has no cap', async () => {
    world({ plan: 'pro', subscription_status: null }, 49)
    expect((await checkActiveWorkflowLimit('o1')).allowed).toBe(true)
    world({ plan: 'pro', subscription_status: null }, 50)
    expect((await checkActiveWorkflowLimit('o1')).allowed).toBe(false)
    world({ plan: 'enterprise', subscription_status: null }, 300)
    expect((await checkActiveWorkflowLimit('o1')).allowed).toBe(true)
  })
  it('a lapsed Pro organization is limited like Free', async () => {
    world({ plan: 'pro', subscription_status: 'cancelled', current_period_end: new Date(Date.now() - 10 * 86_400_000).toISOString() }, 10)
    expect((await checkActiveWorkflowLimit('o1')).allowed).toBe(false)
  })
})

describe('turning a workflow on', () => {
  const put = async (body: Record<string, unknown>, isActive: boolean) => {
    const rpcCalls: string[] = []
    const base = (supabaseAdmin as any).from
    ;(supabaseAdmin as any).rpc = async (name: string) => { rpcCalls.push(name); return { data: { id: 'target', is_active: true }, error: null } }
    const from = (supabaseAdmin as any).from
    ;(supabaseAdmin as any).from = (table: string) => {
      const b = from(table)
      if (table === 'workflows') {
        const real = b.select.bind(b)
        // The workflow being edited, as verifyOrgAccess reads it (published_version
        // set: the draft/publish model — metadata activation requires an in-sync
        // published snapshot, which this mock provides).
        b.select = (...a: any[]) => { const q = real(...a); const orig = q.eq.bind(q); q.eq = (f: string, v: unknown) => (f === 'id' && v === 'target' ? Object.assign(q, { then: (res: any) => Promise.resolve({ data: [{ id: 'target', project_id: 'p1', is_active: isActive, is_valid: true, version: 1, published_version: 1, validation_errors: [] }], error: null }).then(res), maybeSingle: () => Promise.resolve({ data: { id: 'target', project_id: 'p1', is_active: isActive, is_valid: true, version: 1, published_version: 1, validation_errors: [] }, error: null }), single: () => Promise.resolve({ data: { id: 'target', project_id: 'p1', is_active: isActive, is_valid: true, version: 1, published_version: 1, validation_errors: [] }, error: null }) }) : orig(f, v)); return q }
      }
      return b
    }
    void base
    const mod = await import('@/app/api/v1/workflows/[id]/route')
    const res: Response = await (mod as any).PUT(new NextRequest('https://app.test/api/v1/workflows/target', {
      method: 'PUT', headers: { authorization: `Bearer ${await sign('u1')}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: 'target' }) } as any)
    return { status: res.status, body: await res.json(), rpcCalls }
  }
  const originalRpc = (supabaseAdmin as any).rpc
  afterEach(() => { ;(supabaseAdmin as any).rpc = originalRpc })

  it('refuses with a plain upgrade message when Free already has 3 active', async () => {
    world({ plan: 'free' }, 3)
    const r = await put({ isActive: true }, false)
    expect(r.status).toBe(402)
    expect(r.body.error).toContain('3 active workflows')
    expect(r.rpcCalls).toEqual([])
  })
  it('allows it under the cap, and never blocks turning one off or editing an already-active one', async () => {
    world({ plan: 'free' }, 2)
    expect((await put({ isActive: true }, false)).status).toBe(200)
    world({ plan: 'free' }, 3)
    expect((await put({ isActive: false }, true)).status).toBe(200)
    expect((await put({ isActive: true }, true)).status).toBe(200)
  })
})

describe('run limits for triggers', () => {
  it('finds the organization from the project', async () => {
    ;(supabaseAdmin as any).from = makeDb({
      organizations: [{ id: 'o1', plan: 'free', subscription_status: null }],
      projects: [{ id: 'p1', org_id: 'o1' }],
      executions: Array.from({ length: 100 }, (_, i) => ({ id: `e${i}`, project_id: 'p1', created_at: new Date().toISOString() })),
    })
    expect((await checkPlanLimitForProject('p1')).allowed).toBe(false)
    await expect(checkPlanLimitForProject('missing')).rejects.toBeInstanceOf(QuotaVerificationError)
  })
  it('webhooks are checked before the delivery is reserved, and never dropped when the check itself fails', () => {
    const handler = fs.readFileSync('src/services/webhook-handler.ts', 'utf8')
    const check = handler.indexOf('checkPlanLimitForProject(projectId)')
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(handler.indexOf("rpc('reserve_webhook_delivery'"))
    expect(handler).toContain("statusCode: 402")
    expect(handler).toContain('requesting webhook retry')
    expect(handler).toContain('statusCode: 503')
    expect(handler).not.toContain('accepting the webhook')
  })
  it('schedules are checked before the run starts, skip the occurrence and still move the schedule on', () => {
    const worker = fs.readFileSync('src/services/execution-worker.ts', 'utf8')
    const check = worker.indexOf('checkPlanLimit(orgId)')
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(worker.indexOf("triggeredBy: 'schedule'"))
    const skipped = worker.slice(check, worker.indexOf("triggeredBy: 'schedule'"))
    expect(skipped).toContain('next_run_at: retryAt.toISOString()')
    expect(skipped).toContain('quotaRetryAt')
    expect(skipped).toContain('continue')
  })
  it('API tokens are held to the monthly cap like everyone else', () => {
    const route = fs.readFileSync('src/app/api/v1/workflows/[id]/execute/route.ts', 'utf8')
    expect(route).toContain('checkPlanLimit(ctx.orgId)')
    expect(route).not.toContain('if (!ctx.apiTokenId)')
    expect(route.indexOf('checkPlanLimit(ctx.orgId)')).toBeLessThan(route.indexOf('startExecution({'))
  })
})
