import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { computeEntryHash } from '@/services/audit-log-chaining'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as ROUTE from '@/app/api/v1/organizations/[id]/audit-chain/route'

const original = { from: (supabaseAdmin as any).from }
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
let readFails = false

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables)
  ;(supabaseAdmin as any).from = (table: string) => {
    if (table !== 'audit_logs') return fake.from(table)
    // The chain check reads in pages: select, eq, not, order, range.
    const rows = () => (tables.audit_logs ?? []).filter(r => r.entry_hash && r.org_id === filterOrg).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    let filterOrg = ''
    const b: any = {
      select: () => b, not: () => b, order: () => b,
      eq: (_f: string, v: string) => { filterOrg = v; return b },
      range: (from: number, to: number) => Promise.resolve(readFails ? { data: null, error: { message: 'boom secret-detail' } } : { data: rows().slice(from, to + 1), error: null }),
      insert: () => Promise.resolve({ data: null, error: null }),
    }
    return b
  }
})
afterAll(() => { auth.current?.stop(); (supabaseAdmin as any).from = original.from })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], api_tokens: [] })
  readFails = false
})
async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `chain-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return auth.current!.mint(userId)
}
const call = (token: string | null, orgId: string) => ROUTE.GET(new NextRequest(`https://app.test/api/v1/organizations/${orgId}/audit-chain`, {
  headers: token ? { authorization: `Bearer ${token}` } : {},
}), { params: Promise.resolve({ id: orgId }) })

function chain(orgId: string, count: number): Row[] {
  const out: Row[] = []
  let prev = 'GENESIS'
  for (let i = 0; i < count; i++) {
    const createdAt = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()
    const hash = computeEntryHash({ prevHash: prev, orgId, userId: '', action: 'a', resourceType: 'x', resourceId: '', createdAt })
    out.push({ id: `audit-${i}`, org_id: orgId, user_id: null, action: 'a', resource_type: 'x', resource_id: null, created_at: createdAt, prev_hash: prev, entry_hash: hash })
    prev = hash
  }
  return out
}

describe('GET /api/v1/organizations/{id}/audit-chain', () => {
  test('needs sign-in, an owner or admin role and the caller\'s own organization', async () => {
    expect((await call(null, 'org-a')).status).toBe(401)
    expect((await call(await signIn('member'), 'org-a')).status).toBe(403)
    expect((await call(await signIn('admin'), 'org-b')).status).toBe(404)
  })

  test('an intact chain is reported valid with its size', async () => {
    tables.audit_logs.push(...chain('org-a', 5))
    const res = await call(await signIn('owner'), 'org-a')
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ valid: true, totalEntries: 5, chainedEntries: 5 })
  })

  test('a changed entry is reported with where it broke', async () => {
    tables.audit_logs.push(...chain('org-a', 5))
    tables.audit_logs[3].action = 'tampered'
    const data = (await (await call(await signIn('admin'), 'org-a')).json()).data
    expect(data.valid).toBe(false)
    expect(data.brokenAtId).toBe('audit-3')
  })

  test('an unreadable log is an error, never a valid chain, and the message hides the cause', async () => {
    readFails = true
    const res = await call(await signIn('owner'), 'org-a')
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret-detail')
  })

  test('only a few checks a minute per person', async () => {
    const token = await signIn('owner')
    const statuses: number[] = []
    for (let i = 0; i < 7; i++) statuses.push((await call(token, 'org-a')).status)
    expect(statuses.filter(s => s === 429).length).toBeGreaterThanOrEqual(1)
  })
})
