import { afterEach, describe, expect, it } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import {
  PLAN_PAUSE_REASON, clearPlanPauseFlag, checkDataStoreWritable, checkMemberLimit, checkSubscriptionCanResume,
  getEffectivePlan, pauseExcessSubscriptionsForFree, restorePlanPausedSubscriptions, restorePlanPausedWorkflows,
} from '@/lib/plan-limits'

type Row = Record<string, any>
const original = (supabaseAdmin as any).from
afterEach(() => { ;(supabaseAdmin as any).from = original })

// In-memory stand-in with real ordering, neq and updates that change the rows.
function makeDb(tables: Record<string, Row[]>) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    const orders: Array<[string, boolean]> = []
    let countMode = false, head = false, patch: Row | null = null
    const run = () => {
      let hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      for (const [f, asc] of [...orders].reverse()) hit = [...hit].sort((a, b) => (a[f] < b[f] ? -1 : a[f] > b[f] ? 1 : 0) * (asc ? 1 : -1))
      if (patch) { for (const r of hit) Object.assign(r, patch); return { data: hit, error: null } }
      return { data: head ? null : hit, error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      neq(f: string, v: unknown) { filters.push(r => r[f] !== v); return b },
      in(f: string, v: unknown[]) { filters.push(r => v.includes(r[f])); return b },
      update(p: Row) { patch = p; return b },
      order(f: string, o?: { ascending?: boolean }) { orders.push([f, o?.ascending !== false]); return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

const sub = (n: number, over: Row = {}): Row => ({ id: `s${n}`, org_id: 'o1', status: 'active', paused_reason: null, created_at: `2026-01-0${n}`, ...over })
const FREE = [{ id: 'o1', plan: 'free', subscription_status: null, current_period_end: null }]
const PRO = [{ id: 'o1', plan: 'pro', subscription_status: 'active', current_period_end: new Date(Date.now() + 5 * 86_400_000).toISOString() }]

describe('members above the Free limit', () => {
  const members = (n: number, status = 'active') => Array.from({ length: n }, (_, i) => ({ id: `m${status}${i}`, org_id: 'o1', status }))
  it('refuses a new invitation at the limit, counting pending invitations', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: FREE, organization_members: [...members(4), ...members(1, 'invited')] })
    const r = await checkMemberLimit('o1')
    expect(r).toMatchObject({ allowed: false, count: 5, max: 5 })
    expect(r.reason).toContain('Remove someone')
  })
  it('allows an invitation below the limit and ignores suspended members', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: FREE, organization_members: [...members(3), ...members(4, 'suspended')] })
    expect((await checkMemberLimit('o1')).allowed).toBe(true)
  })
  it('keeps everyone when over the limit and only blocks new invitations', async () => {
    const rows = members(8)
    ;(supabaseAdmin as any).from = makeDb({ organizations: FREE, organization_members: rows })
    expect((await checkMemberLimit('o1')).allowed).toBe(false)
    expect(rows).toHaveLength(8)
    expect(rows.every(r => r.status === 'active')).toBe(true)
  })
  it('a paid plan has a higher limit', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: PRO, organization_members: members(8) })
    expect((await checkMemberLimit('o1')).allowed).toBe(true)
  })
})

describe('event subscriptions above the Free limit', () => {
  it('pauses the newest extras, keeps the oldest, and never deletes', async () => {
    const subs = [sub(3), sub(1), sub(4), sub(2)]
    ;(supabaseAdmin as any).from = makeDb({ event_subscriptions: subs })
    expect(await pauseExcessSubscriptionsForFree('o1')).toBe(2)
    expect(subs.map(s => [s.id, s.status])).toEqual([['s3', 'paused'], ['s1', 'active'], ['s4', 'paused'], ['s2', 'active']])
    expect(subs.filter(s => s.status === 'paused').every(s => s.paused_reason === PLAN_PAUSE_REASON && s.paused_at)).toBe(true)
    expect(subs).toHaveLength(4)
  })
  it('does nothing at or under the limit and leaves other orgs alone', async () => {
    const subs = [sub(1), sub(2), sub(3, { org_id: 'o2' }), sub(4, { org_id: 'o2' }), sub(5, { org_id: 'o2' })]
    ;(supabaseAdmin as any).from = makeDb({ event_subscriptions: subs })
    expect(await pauseExcessSubscriptionsForFree('o1')).toBe(0)
    expect(subs.every(s => s.status === 'active')).toBe(true)
  })
  it('restores only plan-paused subscriptions, not ones paused by failures', async () => {
    const subs = [sub(1, { status: 'paused', paused_reason: PLAN_PAUSE_REASON }), sub(2, { status: 'paused', paused_reason: 'consecutive_failures' }), sub(3)]
    ;(supabaseAdmin as any).from = makeDb({ event_subscriptions: subs })
    expect(await restorePlanPausedSubscriptions('o1', 'pro')).toBe(1)
    expect(subs.map(s => s.status)).toEqual(['active', 'paused', 'active'])
    expect(subs[0].paused_reason).toBeNull()
  })
  it('restores up to the new plan limit', async () => {
    const subs = [sub(1), sub(2, { status: 'paused', paused_reason: PLAN_PAUSE_REASON }), sub(3, { status: 'paused', paused_reason: PLAN_PAUSE_REASON })]
    ;(supabaseAdmin as any).from = makeDb({ event_subscriptions: subs })
    expect(await restorePlanPausedSubscriptions('o1', 'free')).toBe(1)
    expect(subs.map(s => s.status)).toEqual(['active', 'active', 'paused'])
  })
  it('every billing webhook restore also brings back subscriptions', async () => {
    const subs = [sub(1, { status: 'paused', paused_reason: PLAN_PAUSE_REASON })]
    ;(supabaseAdmin as any).from = makeDb({ projects: [], event_subscriptions: subs })
    await restorePlanPausedWorkflows('o1', 'pro')
    expect(subs[0].status).toBe('active')
  })
  it('a plan-paused subscription cannot be switched on again while the org is at the limit', async () => {
    const subs = [sub(1), sub(2), sub(3, { status: 'paused', paused_reason: PLAN_PAUSE_REASON })]
    ;(supabaseAdmin as any).from = makeDb({ organizations: FREE, event_subscriptions: subs })
    const r = await checkSubscriptionCanResume('o1', 's3')
    expect(r.allowed).toBe(false)
    expect(r.reason).toContain('upgrade')
    subs[0].status = 'disabled'
    expect((await checkSubscriptionCanResume('o1', 's3')).allowed).toBe(true)
  })
  it('a lapsed paid org drops to Free and its extra subscriptions pause after the grace period', async () => {
    const lapsed = [{ id: 'o1', plan: 'pro', subscription_status: 'cancelled', current_period_end: new Date(Date.now() - 10 * 86_400_000).toISOString() }]
    const subs = [sub(1), sub(2), sub(3)]
    ;(supabaseAdmin as any).from = makeDb({ organizations: lapsed, projects: [], event_subscriptions: subs })
    const r = await getEffectivePlan('o1')
    expect(r.plan).toBe('free')
    expect(subs.map(s => s.status)).toEqual(['active', 'active', 'paused'])
  })
})

describe('data stores above the Free limit', () => {
  const stores = [{ id: 'd3', org_id: 'o1', created_at: '2026-01-03' }, { id: 'd1', org_id: 'o1', created_at: '2026-01-01' }, { id: 'd2', org_id: 'o1', created_at: '2026-01-02' }]
  it('keeps the oldest stores writable and makes the rest read only', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: FREE, data_stores: stores })
    expect((await checkDataStoreWritable('o1', 'd1')).allowed).toBe(true)
    expect((await checkDataStoreWritable('o1', 'd2')).allowed).toBe(true)
    const third = await checkDataStoreWritable('o1', 'd3')
    expect(third.allowed).toBe(false)
    expect(third.reason).toContain('read only')
  })
  it('a paid plan writes to every store', async () => {
    ;(supabaseAdmin as any).from = makeDb({ organizations: PRO, data_stores: stores })
    expect((await checkDataStoreWritable('o1', 'd3')).allowed).toBe(true)
  })
  it('the write paths check it and deleting rows stays allowed', async () => {
    const { readFileSync } = await import('node:fs')
    const node = readFileSync('src/services/data-store-node.ts', 'utf8')
    // import + set + increment + add/update
    expect(node.match(/checkDataStoreWritable/g)?.length).toBe(4)
    const route = readFileSync('src/app/api/v1/data-stores/[id]/rows/route.ts', 'utf8')
    const put = route.slice(route.indexOf('async PUT'), route.indexOf('async DELETE'))
    expect(put).toContain('checkDataStoreWritable')
    expect(route.slice(route.indexOf('async DELETE'))).not.toContain('checkDataStoreWritable')
  })
})

describe('wiring', () => {
  it('the member invite route and subscription resume use the checks', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/app/api/v1/organizations/members/route.ts', 'utf8')).toContain('checkMemberLimit')
    expect(readFileSync('src/services/event-subscription-service.ts', 'utf8')).toContain('checkSubscriptionCanResume')
  })
})

describe('plan pause flag on a workflow a person changes', () => {
  const wf = (id: string, over: Row = {}): Row => ({ id, project_id: 'p1', is_active: false, is_valid: true, paused_by_plan: true, updated_at: '2026-01-01', ...over })
  it('clears the flag so an upgrade does not switch back on a workflow the person turned off', async () => {
    const workflows = [wf('a'), wf('b')]
    ;(supabaseAdmin as any).from = makeDb({ projects: [{ id: 'p1', org_id: 'o1' }], workflows, event_subscriptions: [] })
    // The person switched "a" on, then off again. Their last action clears the flag.
    expect(await clearPlanPauseFlag('a')).toBe(true)
    expect(workflows[0].paused_by_plan).toBe(false)
    expect(await restorePlanPausedWorkflows('o1', 'pro')).toBe(1)
    expect(workflows.map(w => w.is_active)).toEqual([false, true])
  })
  it('does nothing for a workflow the plan did not pause', async () => {
    const workflows = [wf('a', { paused_by_plan: false })]
    ;(supabaseAdmin as any).from = makeDb({ workflows })
    expect(await clearPlanPauseFlag('a')).toBe(false)
  })
  it('both workflow update paths clear it when the active state is sent', async () => {
    const { readFileSync } = await import('node:fs')
    const route = readFileSync('src/app/api/v1/workflows/[id]/route.ts', 'utf8')
    expect(route.match(/clearPlanPauseFlag\(id\)/g)?.length).toBe(2)
  })
})

describe('atomic member cap', () => {
  it('invitations go through the database wrappers with the plan cap', async () => {
    const { readFileSync } = await import('node:fs')
    const svc = readFileSync('src/lib/supabase-service.ts', 'utf8')
    expect(svc).toContain("rpc('create_organization_invitation_within_limit'")
    expect(svc).toContain("rpc('activate_existing_organization_member_within_limit'")
    expect(svc.match(/p_max_members: maxMembers/g)?.length).toBe(2)
    expect(readFileSync('src/app/api/v1/organizations/members/route.ts', 'utf8')).toContain('memberLimit.max')
    const sql = readFileSync('supabase/migrations/0148_member_limit_atomic.sql', 'utf8')
    expect(sql).toContain('pg_advisory_xact_lock')
    expect(sql).toContain("raise exception 'Member limit reached'")
  })
  it('the openapi inventory lists the liveness probe as public', async () => {
    const { readFileSync } = await import('node:fs')
    const doc = JSON.parse(readFileSync('src/app/api/v1/docs/openapi.generated.json', 'utf8'))
    expect(doc.paths['/api/v1/live'].get.security).toEqual([])
  })
})
