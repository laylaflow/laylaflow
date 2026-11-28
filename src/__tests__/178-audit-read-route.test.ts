import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as ROUTE from '@/app/api/v1/organizations/[id]/audit/route'

// Route-level tests for GET /api/v1/organizations/{id}/audit — the read side
// of the tamper-evident audit trail. A capture builder records the exact
// query the service builds, so every filter is asserted against the real
// query construction, not mocked away.

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
}
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
const capturedQueries: Array<Row> = []

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).from = (table: string) => {
    if (table !== 'audit_logs') return fake.from(table)
    const cap: Row = { eq: [] as Array<[string, unknown]> }
    const applyFilters = (rows: Row[]) => rows
      .filter(r => (cap.eq as Array<[string, unknown]>).every(([f, v]) => (r as Row)[f] === v))
      .filter(r => !cap.ilike || String((r as Row)[cap.ilike[0]]).toLowerCase().startsWith(String(cap.ilike[1]).replace(/\\%/g, '%').replace(/\\_/g, '_').replace(/%.*/, '').toLowerCase()))
      .filter(r => !cap.gte || String((r as Row)[cap.gte[0]]) >= String(cap.gte[1]))
      .filter(r => !cap.lte || String((r as Row)[cap.lte[0]]) <= String(cap.lte[1]))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    const b: any = {
      select: () => b,
      eq: (f: string, v: unknown) => { (cap.eq as Array<[string, unknown]>).push([f, v]); return b },
      ilike: (f: string, v: string) => { cap.ilike = [f, v]; return b },
      gte: (f: string, v: string) => { cap.gte = [f, v]; return b },
      lte: (f: string, v: string) => { cap.lte = [f, v]; return b },
      order: (f: string, o: { ascending: boolean }) => { cap.order = [f, o.ascending]; return b },
      range: (from: number, to: number) => { cap.range = [from, to]; return b },
      then: (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
        capturedQueries.push(cap)
        const rows = applyFilters(tables.audit_logs ?? [])
        const [from, to] = cap.range ?? [0, 24]
        return Promise.resolve({ data: rows.slice(from, to + 1), error: null, count: rows.length }).then(resolve, reject)
      },
    }
    return b
  }
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [] })
  capturedQueries.length = 0
})

let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `audit-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({
    id: `member-row-${counter}`,
    org_id: orgId,
    user_id: userId,
    email: `${userId}@example.com`,
    role,
    status: 'active',
  })
  return auth.current!.mint(userId)
}

function seedEvent(overrides: Partial<Row> = {}) {
  const row = {
    id: `audit-${++counter}`,
    org_id: 'org-a',
    user_id: 'audit-user-someone',
    action: 'POST /api/v1/workflows',
    resource_type: 'workflow',
    resource_id: 'wf-1',
    created_at: new Date(Date.UTC(2026, 0, 1) + counter * 1000).toISOString(),
    ip_address: '10.0.0.1',
    metadata: { sealed: 'ciphertext' },
    ...overrides,
  }
  tables.audit_logs.push(row)
  return row
}

function call(token: string | null, orgId = 'org-a', query = '') {
  return ROUTE.GET(new NextRequest(`https://app.test/api/v1/organizations/${orgId}/audit${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  }), { params: Promise.resolve({ id: orgId }) })
}

describe('GET /api/v1/organizations/{id}/audit', () => {
  test('needs sign-in, an owner or admin role, and the caller\'s own organization', async () => {
    expect((await call(null)).status).toBe(401)
    expect((await call(await signIn('member'))).status).toBe(403)
    // An admin of another organization gets 404, not 403: the other org's
    // existence is not even confirmed.
    expect((await call(await signIn('admin', 'org-b'), 'org-a')).status).toBe(404)
  })

  test('lists events newest first with pagination, and never the sealed metadata', async () => {
    seedEvent()
    seedEvent()
    seedEvent()
    const res = await call(await signIn('owner'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.pagination.total).toBe(3)
    expect(body.data.data).toHaveLength(3)
    expect(body.data.data[0].action).toBe('POST /api/v1/workflows')
    expect(body.data.data[0]).toHaveProperty('userId')
    expect(body.data.data[0]).toHaveProperty('createdAt')
    expect(JSON.stringify(body)).not.toContain('metadata')
    expect(JSON.stringify(body)).not.toContain('ciphertext')
  })

  test('org scoping is always applied, newest-first ordering is pinned', async () => {
    seedEvent()
    await call(await signIn('admin'))
    const cap = capturedQueries[capturedQueries.length - 1]
    expect(cap.eq).toContainEqual(['org_id', 'org-a'])
    expect(cap.order).toEqual(['created_at', false])
  })

  test('every documented filter reaches the query: user, action prefix, resource, date range', async () => {
    seedEvent()
    const query = '?userId=user-42&action=member.&resourceType=workflow&resourceId=wf-9&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z'
    const res = await call(await signIn('owner'), 'org-a', query)
    expect(res.status).toBe(200)
    const cap = capturedQueries[capturedQueries.length - 1]
    expect(cap.eq).toContainEqual(['user_id', 'user-42'])
    expect(cap.eq).toContainEqual(['resource_type', 'workflow'])
    expect(cap.eq).toContainEqual(['resource_id', 'wf-9'])
    expect(cap.ilike).toEqual(['action', 'member.%'])
    expect(cap.gte).toEqual(['created_at', '2026-01-01T00:00:00Z'])
    expect(cap.lte).toEqual(['created_at', '2026-02-01T00:00:00Z'])
  })

  test('special characters in the action filter are escaped, not wildcarded', async () => {
    seedEvent({ action: '50% off' })
    await call(await signIn('admin'), 'org-a', '?action=50%25%20off')
    const cap = capturedQueries[capturedQueries.length - 1]
    expect(cap.ilike).toEqual(['action', '50\\% off%'])
  })

  test('unparseable date bounds are rejected', async () => {
    expect((await call(await signIn('admin'), 'org-a', '?from=not-a-date')).status).toBe(400)
    expect((await call(await signIn('admin'), 'org-a', '?to=also-bad')).status).toBe(400)
  })

  test('filter results are actually filtered, not just requested', async () => {
    seedEvent({ user_id: 'user-alice', action: 'member.invited' })
    seedEvent({ user_id: 'user-bob', action: 'workflow.updated' })
    const res = await call(await signIn('owner'), 'org-a', '?userId=user-alice')
    const body = await res.json()
    expect(body.data.pagination.total).toBe(1)
    expect(body.data.data[0].userId).toBe('user-alice')
  })

  test('reading is rate-limited but generous enough for real paging', async () => {
    const token = await signIn('owner')
    const statuses: number[] = []
    for (let i = 0; i < 33; i++) statuses.push((await call(token)).status)
    expect(statuses.filter(s => s === 429).length).toBeGreaterThanOrEqual(1)
    expect(statuses.filter(s => s === 200).length).toBeGreaterThanOrEqual(25)
  })
})
