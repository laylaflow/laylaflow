import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { supabaseAdmin } from '@/lib/db'
import { hashMcpArguments } from '@/services/mcp-server-registry'
import { decideReviewerRule, OTHER_REVIEWER_REQUIRED_MESSAGE } from '@/services/mcp-reviewers'

type Row = Record<string, any>

// ── A tiny in-memory stand-in for supabaseAdmin.from(): filters, update, insert, counts ──
function makeDb(tables: Record<string, Row[]>, opts: { claimError?: string } = {}) {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = []
    let patch: Row | null = null
    let insertRow: Row | null = null
    let countMode = false
    let head = false
    let limitN = Infinity
    const rows = () => (tables[table] ??= [])
    const matched = () => rows().filter((row) => filters.every((f) => f(row)))
    const run = () => {
      if (insertRow) { rows().push(insertRow); return { data: [insertRow], error: null } }
      if (patch) {
        if (table === 'mcp_tool_call_requests' && patch.status === 'running' && opts.claimError) return { data: null, error: { message: opts.claimError } }
        const hit = matched(); for (const row of hit) Object.assign(row, patch); return { data: hit, error: null }
      }
      const hit = matched().slice(0, limitN)
      return { data: head ? null : hit, error: null, ...(countMode ? { count: matched().length } : {}) }
    }
    const b: any = {
      select(_cols?: string, o?: { count?: string; head?: boolean }) { if (o?.count) countMode = true; if (o?.head) head = true; return b },
      eq(f: string, v: unknown) { filters.push((r) => r[f] === v); return b },
      neq(f: string, v: unknown) { filters.push((r) => r[f] !== v); return b },
      in(f: string, vs: unknown[]) { filters.push((r) => vs.includes(r[f])); return b },
      gt(f: string, v: string) { filters.push((r) => String(r[f]) > v); return b },
      lt(f: string, v: string) { filters.push((r) => String(r[f]) < v); return b },
      is(f: string, v: unknown) { filters.push((r) => (v === null ? r[f] == null : r[f] === v)); return b },
      not(f: string, op: string, v: unknown) { if (op === 'is') filters.push((r) => (v === null ? r[f] != null : r[f] !== v)); return b },
      order() { return b }, limit(n: number) { limitN = n; return b },
      update(p: Row) { patch = p; return b }, insert(r: Row) { insertRow = { ...r }; return b },
      maybeSingle() { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }) },
      single() { return b.maybeSingle() },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) { return Promise.resolve(run()).then(resolve, reject) },
    }
    return b
  }
  return from
}

let server: ReturnType<typeof Bun.serve>
let sign: (userId: string) => Promise<string>
const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const original = (supabaseAdmin as any).from

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ keys: [jwk] }) })
  const base = `http://127.0.0.1:${server.port}`
  process.env.NEXT_PUBLIC_SUPABASE_URL = base
  sign = (userId) => new SignJWT({ email: `${userId}@example.com` }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setSubject(userId).setIssuer(`${base}/auth/v1`).setAudience('authenticated').setIssuedAt().setExpirationTime('10m').sign(privateKey)
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original
  server?.stop(true)
  if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl
})

const ARGS = { pageId: 'p-1' }
const world = (members: Array<[string, string, string]>, requestedBy: string | null, opts: { claimError?: string } = {}) => {
  const tables: Record<string, Row[]> = {
    profiles: members.map(([id]) => ({ id, org_id: 'org-a', email: `${id}@example.com` })),
    organization_members: members.map(([id, role, status]) => ({ id: `m-${id}`, org_id: 'org-a', user_id: id, role, status, email: `${id}@example.com` })),
    mcp_servers: [{ id: 'mcp-1', org_id: 'org-a', name: 'KB', status: 'active', server_url: 'https://127.0.0.1:1/mcp', auth_type: 'none', auth_header_name: null, encrypted_auth: null }],
    mcp_server_tool_grants: [{ server_id: 'mcp-1', org_id: 'org-a', tool_name: 'delete_page', enabled: true, read_only: false, server_url: 'https://127.0.0.1:1/mcp' }],
    mcp_tool_call_requests: [{ id: 'mcr-1', org_id: 'org-a', server_id: 'mcp-1', tool_name: 'delete_page', arguments: ARGS, arguments_sha256: hashMcpArguments(ARGS),
      server_url: 'https://127.0.0.1:1/mcp', status: 'pending', requested_by: requestedBy, reviewed_by: null, self_approved: false,
      expires_at: new Date(Date.now() + 3600e3).toISOString(), created_at: new Date().toISOString(), proposed_by_agent_run_id: requestedBy ? 'run-1' : null }],
    audit_logs: [], api_tokens: [],
  }
  ;(supabaseAdmin as any).from = makeDb(tables, opts)
  return tables
}
const call = async (handler: any, userId: string, method: string, path: string, body?: unknown, params: Record<string, string> = { id: 'mcp-1', requestId: 'mcr-1' }) => {
  const req = new NextRequest(`https://app.test${path}`, { method, headers: { authorization: `Bearer ${await sign(userId)}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const res: Response = await handler(req, { params: Promise.resolve(params) })
  return { status: res.status, json: await res.json() as any }
}
const decide = async () => (await import('@/app/api/v1/mcp-servers/[id]/requests/[requestId]/route')).POST as any
const list = async () => (await import('@/app/api/v1/mcp-servers/[id]/requests/route')).GET as any
const pendingEndpoint = async () => (await import('@/app/api/v1/mcp-servers/pending-requests/route')).GET as any
const PATH = '/api/v1/mcp-servers/mcp-1/requests/mcr-1'

describe('reviewer rule (pure)', () => {
  test('only the requester is restricted, and only while another reviewer exists', () => {
    expect(decideReviewerRule({ requestedBy: 'a', reviewerId: 'b', otherReviewerExists: true })).toEqual({ allowed: true, selfApproved: false })
    expect(decideReviewerRule({ requestedBy: null, reviewerId: 'a', otherReviewerExists: true })).toEqual({ allowed: true, selfApproved: false })
    expect(decideReviewerRule({ requestedBy: 'a', reviewerId: 'a', otherReviewerExists: true })).toEqual({ allowed: false, message: OTHER_REVIEWER_REQUIRED_MESSAGE })
    expect(decideReviewerRule({ requestedBy: 'a', reviewerId: 'a', otherReviewerExists: false })).toEqual({ allowed: true, selfApproved: true })
  })
})

describe('MCP approval route enforces the reviewer rule (real handlers, real session auth, in-memory data)', () => {
  const TWO: Array<[string, string, string]> = [['u-a', 'owner', 'active'], ['u-b', 'admin', 'active']]

  test('requester cannot approve own request while another active admin exists, and nothing is claimed', async () => {
    const t = world(TWO, 'u-a')
    const res = await call(await decide(), 'u-a', 'POST', PATH, { decision: 'approve' })
    expect(res.status).toBe(403)
    expect(res.json.error).toContain('another owner or admin must approve')
    expect(t.mcp_tool_call_requests[0]).toMatchObject({ status: 'pending', reviewed_by: null, self_approved: false })
  })

  test('requester can still reject their own request', async () => {
    const t = world(TWO, 'u-a')
    const res = await call(await decide(), 'u-a', 'POST', PATH, { decision: 'reject' })
    expect(res.status).toBe(200)
    expect(t.mcp_tool_call_requests[0]).toMatchObject({ status: 'rejected', reviewed_by: 'u-a' })
  })

  test('another admin can approve, and it is not marked self-approved', async () => {
    const t = world(TWO, 'u-a')
    const res = await call(await decide(), 'u-b', 'POST', PATH, { decision: 'approve' })
    expect(res.status).toBe(200)
    expect(t.mcp_tool_call_requests[0]).toMatchObject({ reviewed_by: 'u-b', self_approved: false })
    expect(['succeeded', 'failed']).toContain(t.mcp_tool_call_requests[0].status)
  })

  test('a sole reviewer may approve their own request, and it is recorded as self-approved', async () => {
    const t = world([['u-a', 'owner', 'active'], ['u-s', 'admin', 'suspended'], ['u-i', 'admin', 'invited'], ['u-m', 'member', 'active']], 'u-a')
    const res = await call(await decide(), 'u-a', 'POST', PATH, { decision: 'approve' })
    expect(res.status).toBe(200)
    expect(t.mcp_tool_call_requests[0]).toMatchObject({ reviewed_by: 'u-a', self_approved: true })
  })

  test('a request with no recorded requester can be approved by any admin', async () => {
    const t = world(TWO, null)
    expect((await call(await decide(), 'u-a', 'POST', PATH, { decision: 'approve' })).status).toBe(200)
    expect(t.mcp_tool_call_requests[0]).toMatchObject({ reviewed_by: 'u-a', self_approved: false })
  })

  test('if the database rule fires (another admin joined meanwhile) the answer is a clear 403', async () => {
    world([['u-a', 'owner', 'active']], 'u-a', { claimError: 'mcp_reviewer_rule: another owner or admin must approve this request' })
    const res = await call(await decide(), 'u-a', 'POST', PATH, { decision: 'approve' })
    expect(res.status).toBe(403)
    expect(res.json.error).toContain('Another owner or admin must approve')
  })

  test('the list tells the requester it is theirs and whether anyone else can approve', async () => {
    world(TWO, 'u-a')
    const mine = await call(await list(), 'u-a', 'GET', '/api/v1/mcp-servers/mcp-1/requests')
    expect(mine.json.data.requests[0].requestedByYou).toBe(true)
    expect(mine.json.data.soleReviewer).toBe(false)
    const theirs = await call(await list(), 'u-b', 'GET', '/api/v1/mcp-servers/mcp-1/requests')
    expect(theirs.json.data.requests[0].requestedByYou).toBe(false)
    expect(theirs.json.data.soleReviewer).toBeNull()
    world([['u-a', 'owner', 'active']], 'u-a')
    expect((await call(await list(), 'u-a', 'GET', '/api/v1/mcp-servers/mcp-1/requests')).json.data.soleReviewer).toBe(true)
  })

  test('the pending endpoint carries the same hints and never the arguments', async () => {
    world(TWO, 'u-a')
    const mine = await call(await pendingEndpoint(), 'u-a', 'GET', '/api/v1/mcp-servers/pending-requests', undefined, {})
    expect(mine.json.data.count).toBe(1)
    expect(mine.json.data.items[0]).toMatchObject({ requestedByYou: true, proposedByAgent: true, serverName: 'KB' })
    expect(mine.json.data.soleReviewer).toBe(false)
    expect(JSON.stringify(mine.json)).not.toContain('pageId')
    const theirs = await call(await pendingEndpoint(), 'u-b', 'GET', '/api/v1/mcp-servers/pending-requests', undefined, {})
    expect(theirs.json.data.items[0].requestedByYou).toBe(false)
    expect(theirs.json.data.soleReviewer).toBeNull()
  })

  test('plain members cannot read pending requests, and expired ones are not listed', async () => {
    const t = world([['u-a', 'owner', 'active'], ['u-m', 'member', 'active']], 'u-a')
    expect((await call(await pendingEndpoint(), 'u-m', 'GET', '/api/v1/mcp-servers/pending-requests', undefined, {})).status).toBe(403)
    t.mcp_tool_call_requests[0].expires_at = new Date(Date.now() - 1000).toISOString()
    expect((await call(await pendingEndpoint(), 'u-a', 'GET', '/api/v1/mcp-servers/pending-requests', undefined, {})).json.data.count).toBe(0)
  })
})
