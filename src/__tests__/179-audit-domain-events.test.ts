import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { AUDIT_ACTIONS, AUDIT_RESOURCES, isDomainAuditedRoute } from '@/services/audit-domain-events'
import * as MEMBERS from '@/app/api/v1/organizations/members/route'
import * as INVITES from '@/app/api/v1/organizations/members/invites/route'
import * as STATUS from '@/app/api/v1/organizations/members/status/route'
import * as TOKENS from '@/app/api/v1/api-tokens/route'
import * as TOKEN_REVOKE from '@/app/api/v1/api-tokens/[id]/route'

// Slice B2 of the collaboration work package: structured domain audit events.
// Every collaboration / service-token mutation now writes ONE structured row
// (action like 'member.role_changed', resource-typed and resource-id'd for the
// reader's filters) and the generic wrapper's coarse "METHOD /path" api_route
// row is suppressed for exactly those routes. These tests pin:
//   - the exact structured row for every mutation endpoint (actor, target,
//     resource type/id, metadata shape)
//   - the coarse-row suppression (no api_route rows for domain-audited paths)
//   - the platform failure convention: an audit-write failure never fails the
//     mutation
//   - the suppression predicate itself (other routes keep their coarse row)

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
  inviteUserByEmail: (supabaseAdmin as any).auth.admin.inviteUserByEmail,
}
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
const rpcCalls: Array<{ name: string; args: Row }> = []
let auditInsertFailure = false
let roleResult: { data: unknown; error: null | { message: string } } | undefined
let removeResult: { data: unknown; error: null | { message: string } } | undefined
let statusResult: { data: unknown; error: null | { message: string } } | undefined
let refreshResult: { data: unknown; error: null | { message: string } } | undefined
let inviteEmailError: { message: string; status?: number } | null = null

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables, {
    rpc(name, args) {
      rpcCalls.push({ name, args })
      if (name === 'update_organization_member_role') return roleResult
      if (name === 'remove_organization_member') return removeResult
      if (name === 'set_organization_member_status') return statusResult
      if (name === 'refresh_organization_invitation') return refreshResult
      if (name === 'create_organization_invitation_within_limit') {
        const row = {
          id: `member-invited-${++counter}`,
          org_id: args.p_org_id,
          user_id: null,
          email: args.p_email,
          role: args.p_role,
          status: 'invited',
          invited_by: args.p_actor_user_id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }
        tables.organization_members.push(row)
        return { data: row, error: null }
      }
      return undefined
    },
    failure(table, op) {
      if (table === 'audit_logs' && op === 'insert' && auditInsertFailure) return { message: 'audit storage unavailable' }
      return null
    },
  })
  ;(supabaseAdmin as any).from = (table: string) => {
    if (table !== 'profiles') return fake.from(table)
    // profiles queries in these routes: the auth context (.eq id) and the
    // invite email lookup (.ilike email). Both shapes are served here.
    let idEq: string | null = null
    let emailLike: string | null = null
    const lookup = () => {
      let rows = tables.profiles ?? []
      if (idEq !== null) rows = rows.filter(p => p.id === idEq)
      if (emailLike !== null) rows = rows.filter(p => String(p.email).toLowerCase() === emailLike)
      return { data: rows[0] ?? null, error: null }
    }
    const b: any = {
      select: () => b,
      eq: (field: string, value: unknown) => { if (field === 'id') idEq = String(value); return b },
      ilike: (_field: string, value: string) => { emailLike = value.replace(/\\/g, '').toLowerCase(); return b },
      maybeSingle: () => Promise.resolve(lookup()),
      then: (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => Promise.resolve(lookup()).then(resolve, reject),
    }
    return b
  }
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).auth.admin.inviteUserByEmail = async () => {
    if (inviteEmailError) throw inviteEmailError
    return { data: {}, error: null }
  }
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  ;(supabaseAdmin as any).auth.admin.inviteUserByEmail = original.inviteUserByEmail
})

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], api_tokens: [], audit_logs: [], organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }] })
  rpcCalls.length = 0
  auditInsertFailure = false
  roleResult = undefined
  removeResult = undefined
  statusResult = undefined
  refreshResult = undefined
  inviteEmailError = null
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a'): Promise<{ token: string; userId: string }> {
  const userId = `audit-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({
    id: `member-row-${counter}`,
    org_id: orgId,
    user_id: userId,
    email: `${userId}@example.com`,
    role,
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  })
  return { token: await auth.current!.mint(userId), userId }
}

function seedMember(role: 'owner' | 'admin' | 'member', status = 'active') {
  const userId = status === 'invited' ? null : `audit-user-${++counter}`
  const row = {
    id: `member-row-${counter + 1000}`,
    org_id: 'org-a',
    user_id: userId,
    email: `${counter}-target@example.com`,
    role,
    status,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
  if (userId) tables.profiles.push({ id: userId, org_id: 'org-a', email: row.email })
  tables.organization_members.push(row)
  return row
}

function seedPendingInvite(role = 'member') {
  const row = {
    id: `member-invite-${++counter}`,
    org_id: 'org-a',
    user_id: null,
    email: `${counter}-pending@example.com`,
    role,
    status: 'invited',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
  tables.organization_members.push(row)
  return row
}

const auditRows = () => tables.audit_logs ?? []

/** Exactly one audit row, structured (never the coarse api_route row). */
function expectSingleAudit(action: string, fields: Partial<Row>) {
  const rows = auditRows()
  expect(rows.length).toBe(1)
  const row = rows[0]
  expect(row.action).toBe(action)
  for (const [key, value] of Object.entries(fields)) expect(row[key]).toEqual(value)
  expect(rows.every((r: Row) => r.resource_type !== 'api_route')).toBe(true)
}

function callMembers(method: 'POST' | 'PATCH' | 'DELETE', token: string | null, init?: { body?: Record<string, unknown>; query?: string }) {
  return MEMBERS[method](new NextRequest(`https://app.test/api/v1/organizations/members${init?.query ?? ''}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  }), { params: Promise.resolve({}) })
}

function callInvites(method: 'POST' | 'DELETE', token: string | null, init?: { body?: Record<string, unknown>; query?: string }) {
  return INVITES[method](new NextRequest(`https://app.test/api/v1/organizations/members/invites${init?.query ?? ''}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  }), { params: Promise.resolve({}) })
}

function callStatus(token: string | null, body: Record<string, unknown>) {
  return STATUS.POST(new NextRequest('https://app.test/api/v1/organizations/members/status', {
    method: 'POST',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({}) })
}

function callTokenCreate(token: string | null, body: Record<string, unknown>) {
  return TOKENS.POST(new NextRequest('https://app.test/api/v1/api-tokens', {
    method: 'POST',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({}) })
}

function callTokenRevoke(token: string | null, id: string) {
  return TOKEN_REVOKE.DELETE(new NextRequest(`https://app.test/api/v1/api-tokens/${id}`, {
    method: 'DELETE',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  }), { params: Promise.resolve({ id }) })
}

describe('isDomainAuditedRoute (coarse-row suppression predicate)', () => {
  test('the four collaboration routes are domain-audited', () => {
    expect(isDomainAuditedRoute('/api/v1/organizations/members')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/organizations/members/invites')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/organizations/members/status')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/api-tokens')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/approvals/apr-123')).toBe(true)
    expect(isDomainAuditedRoute('/api/v1/approvals')).toBe(false)
    expect(AUDIT_ACTIONS.APPROVAL_DECIDED).toBe('approval.decided')
    expect(AUDIT_RESOURCES.APPROVAL).toBe('approval')
  })
  test('the dynamic token route is domain-audited', () => {
    expect(isDomainAuditedRoute('/api/v1/api-tokens/9f1d3c2a-7b4e-4c8a-9a1b-2c3d4e5f6a7b')).toBe(true)
  })
  test('everything else keeps the coarse api_route row', () => {
    expect(isDomainAuditedRoute('/api/v1/workflows')).toBe(false)
    expect(isDomainAuditedRoute('/api/v1/organizations')).toBe(false)
    expect(isDomainAuditedRoute('/api/v1/organizations/org-a/audit')).toBe(false)
    expect(isDomainAuditedRoute('/api/v1/api-tokens-other')).toBe(false)
    expect(isDomainAuditedRoute('/api/v1/projects')).toBe(false)
  })
})

describe('POST /api/v1/organizations/members — member.invited', () => {
  test('owner invites a new email: one structured row with the invitation row id and role/email metadata', async () => {
    const { token, userId } = await signIn('owner')
    const res = await callMembers('POST', token, { body: { email: 'new.person@example.com', role: 'member' } })
    expect(res.status).toBe(201)
    const invitedRow = tables.organization_members.find(r => r.email === 'new.person@example.com')!
    expect(invitedRow).toBeDefined()
    expectSingleAudit(AUDIT_ACTIONS.MEMBER_INVITED, {
      org_id: 'org-a',
      user_id: userId,
      resource_type: AUDIT_RESOURCES.MEMBER,
      resource_id: invitedRow.id,
    })
    // metadata passes through unencrypted without DATA_ENCRYPTION_KEY (test mode).
    expect(auditRows()[0].metadata).toEqual({ role: 'member', email: 'new.person@example.com' })
  })

  test('an audit-write failure never fails the invitation', async () => {
    const { token } = await signIn('owner')
    auditInsertFailure = true
    const res = await callMembers('POST', token, { body: { email: 'bounce@example.com', role: 'member' } })
    expect(res.status).toBe(201)
    expect(auditRows().length).toBe(0)
  })

  test('denied mutations are not audited (unchanged platform behavior)', async () => {
    const { token } = await signIn('member')
    const res = await callMembers('POST', token, { body: { email: 'x@example.com', role: 'member' } })
    expect(res.status).toBe(403)
    expect(auditRows().length).toBe(0)
  })
})

describe('PATCH /api/v1/organizations/members — member.role_changed', () => {
  test('owner promotes a member: structured row carries from/to roles and the target auth-user id', async () => {
    const { token, userId } = await signIn('owner')
    const target = seedMember('member')
    roleResult = { data: { id: target.id, role: 'admin' }, error: null }
    const res = await callMembers('PATCH', token, { body: { userId: target.user_id, role: 'admin' } })
    expect(res.status).toBe(200)
    expectSingleAudit(AUDIT_ACTIONS.MEMBER_ROLE_CHANGED, {
      org_id: 'org-a',
      user_id: userId,
      resource_type: AUDIT_RESOURCES.MEMBER,
      resource_id: target.user_id,
    })
    expect(auditRows()[0].metadata).toEqual({ from: 'member', to: 'admin' })
  })
})

describe('DELETE /api/v1/organizations/members — member.removed', () => {
  test('owner removes a member: structured row targets the removed auth-user id', async () => {
    const { token } = await signIn('owner')
    const target = seedMember('member')
    removeResult = { data: { removed: true }, error: null }
    const res = await callMembers('DELETE', token, { query: `?userId=${target.user_id}` })
    expect(res.status).toBe(200)
    expectSingleAudit(AUDIT_ACTIONS.MEMBER_REMOVED, {
      org_id: 'org-a',
      resource_type: AUDIT_RESOURCES.MEMBER,
      resource_id: target.user_id,
    })
  })
})

describe('POST /api/v1/organizations/members/invites — invite.resent', () => {
  test('admin resends a pending invitation: structured row targets the invitation row id', async () => {
    const { token } = await signIn('admin')
    const invite = seedPendingInvite()
    refreshResult = { data: { id: invite.id, email: invite.email, role: invite.role }, error: null }
    const res = await callInvites('POST', token, { body: { inviteId: invite.id } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.resent).toBe(true)
    expectSingleAudit(AUDIT_ACTIONS.INVITE_RESENT, {
      org_id: 'org-a',
      resource_type: AUDIT_RESOURCES.INVITATION,
      resource_id: invite.id,
    })
  })
})

describe('DELETE /api/v1/organizations/members/invites — invite.revoked', () => {
  test('admin revokes a pending invitation: structured row targets the invitation row id', async () => {
    const { token } = await signIn('admin')
    const invite = seedPendingInvite()
    const res = await callInvites('DELETE', token, { query: `?inviteId=${invite.id}` })
    expect(res.status).toBe(200)
    expectSingleAudit(AUDIT_ACTIONS.INVITE_REVOKED, {
      org_id: 'org-a',
      resource_type: AUDIT_RESOURCES.INVITATION,
      resource_id: invite.id,
    })
    // The revoke itself is real against the in-memory table: the row is gone.
    expect(tables.organization_members.find(r => r.id === invite.id)).toBeUndefined()
  })
})

describe('POST /api/v1/organizations/members/status — member.suspended / member.reactivated', () => {
  test('admin suspends a member: structured row with the member.suspended action', async () => {
    const { token } = await signIn('admin')
    const target = seedMember('member')
    statusResult = { data: { ...target, status: 'suspended' }, error: null }
    const res = await callStatus(token, { userId: target.user_id, action: 'suspend' })
    expect(res.status).toBe(200)
    expectSingleAudit(AUDIT_ACTIONS.MEMBER_SUSPENDED, {
      org_id: 'org-a',
      resource_type: AUDIT_RESOURCES.MEMBER,
      resource_id: target.user_id,
    })
  })

  test('owner reactivates a member: structured row with the member.reactivated action', async () => {
    const { token } = await signIn('owner')
    const target = seedMember('member')
    statusResult = { data: { ...target, status: 'active' }, error: null }
    const res = await callStatus(token, { userId: target.user_id, action: 'reactivate' })
    expect(res.status).toBe(200)
    expectSingleAudit(AUDIT_ACTIONS.MEMBER_REACTIVATED, {
      org_id: 'org-a',
      resource_type: AUDIT_RESOURCES.MEMBER,
      resource_id: target.user_id,
    })
  })
})

describe('POST /api/v1/api-tokens — api_token.created', () => {
  test('admin creates a service token: structured row with name/scopes/expiry, and the raw token never reaches the audit trail', async () => {
    const { token } = await signIn('admin')
    const res = await callTokenCreate(token, { name: 'CI runner', scopes: ['workflows:read'], expiryDays: 30 })
    expect(res.status).toBe(201)
    const body = await res.json()
    const rawToken = body.data.token as string
    expect(rawToken.startsWith('lf_live_')).toBe(true)
    // One structured row; no coarse api_route row.
    const rows = auditRows()
    expect(rows.length).toBe(1)
    expect(rows[0].action).toBe(AUDIT_ACTIONS.API_TOKEN_CREATED)
    expect(rows[0].resource_type).toBe(AUDIT_RESOURCES.API_TOKEN)
    expect(rows[0].metadata.name).toBe('CI runner')
    expect(rows[0].metadata.scopes).toEqual(['workflows:read'])
    expect(typeof rows[0].metadata.expiresAt).toBe('string')
    // The insert returns the DB-generated id, which is what the route passes
    // (pinned by the revoke case below). The in-memory builder emulates the
    // id default, so resource_id is set here like it is against Postgres.
    expect(typeof rows[0].resource_id).toBe('string')
    expect((rows[0].resource_id as string).length).toBeGreaterThan(0)
    // The raw token must never appear in the audit trail.
    expect(JSON.stringify(rows[0])).not.toContain(rawToken)
    expect(JSON.stringify(rows[0])).not.toContain('lf_live_')
  })
})

describe('DELETE /api/v1/api-tokens/[id] — api_token.revoked', () => {
  test('admin revokes a service token: structured row targets the token id', async () => {
    const { token } = await signIn('admin')
    const tokenId = '9f1d3c2a-7b4e-4c8a-9a1b-2c3d4e5f6a7b'
    tables.api_tokens.push({ id: tokenId, org_id: 'org-a', user_id: 'someone-else', name: 'CI runner', revoked_at: null })
    const res = await callTokenRevoke(token, tokenId)
    expect(res.status).toBe(200)
    expectSingleAudit(AUDIT_ACTIONS.API_TOKEN_REVOKED, {
      org_id: 'org-a',
      resource_type: AUDIT_RESOURCES.API_TOKEN,
      resource_id: tokenId,
    })
    // The revoke is real: the seeded row now carries a revoked_at stamp.
    expect(tables.api_tokens[0].revoked_at).not.toBeNull()
  })

  test('revoking an unknown token writes nothing', async () => {
    const { token } = await signIn('admin')
    const res = await callTokenRevoke(token, '9f1d3c2a-7b4e-4c8a-9a1b-2c3d4e5f6a7b')
    expect(res.status).toBe(404)
    expect(auditRows().length).toBe(0)
  })
})
