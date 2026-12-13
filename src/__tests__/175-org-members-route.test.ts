import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as ROUTE from '@/app/api/v1/organizations/members/route'

// Route-level tests for /api/v1/organizations/members — the team management
// surface. Identity contract under test: role changes and removal address the
// AUTH USER's uuid (organization_members.user_id), never the membership row id
// (this is the bug the dashboard had: it sent the row id and the route 404'd).
// Pending invitations (user_id IS NULL) are listed but not addressable.

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
  inviteUserByEmail: (supabaseAdmin as any).auth.admin.inviteUserByEmail,
}
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
const rpcCalls: Array<{ name: string; args: Row }> = []
const memberSelects: string[] = []
const inviteEmails: string[] = []
let updateRoleResult: { data: unknown; error: null | { message: string } } | undefined
let removeResult: { data: unknown; error: null | { message: string } } | undefined
let activateResult: { data: unknown; error: null | { message: string } } | undefined
let inviteEmailError: { message: string } | null = null

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables, {
    rpc(name, args) {
      rpcCalls.push({ name, args })
      if (name === 'update_organization_member_role') return updateRoleResult
      if (name === 'remove_organization_member') return removeResult
      if (name === 'activate_existing_organization_member_within_limit') return activateResult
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
  })
  ;(supabaseAdmin as any).from = (table: string) => {
    if (table === 'organization_members') {
      const builder = fake.from(table)
      const select = builder.select
      builder.select = (fields?: unknown, opts?: unknown) => { memberSelects.push(String(fields)); return select(fields, opts) }
      return builder
    }
    if (table !== 'profiles') return fake.from(table)
    // profiles queries in this route: auth context (.eq id) and the invite
    // lookup (.ilike email). Both shapes are served here, nothing else.
    let idEq: string | null = null
    let emailLike: string | null = null
    let idIn: string[] | null = null
    const lookup = () => {
      let rows = tables.profiles ?? []
      if (idEq !== null) rows = rows.filter(p => p.id === idEq)
      if (idIn !== null) rows = rows.filter(p => idIn!.includes(String(p.id)))
      if (emailLike !== null) rows = rows.filter(p => String(p.email).toLowerCase() === emailLike)
      return { data: rows[0] ?? null, error: null }
    }
    const b: any = {
      select: () => b,
      eq: (field: string, value: unknown) => { if (field === 'id') idEq = String(value); return b },
      in: (field: string, values: unknown[]) => { if (field === 'id') idIn = values.map(String); return b },
      ilike: (_field: string, value: string) => { emailLike = value.replace(/\\/g, '').toLowerCase(); return b },
      maybeSingle: () => Promise.resolve(lookup()),
      then: (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
        const result = idIn !== null ? { data: (tables.profiles ?? []).filter(p => idIn!.includes(String(p.id))), error: null } : lookup()
        return Promise.resolve(result).then(resolve, reject)
      },
    }
    return b
  }
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).auth.admin.inviteUserByEmail = async (email: string) => {
    inviteEmails.push(email)
    if (inviteEmailError) return { data: null, error: inviteEmailError }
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
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }] })
  rpcCalls.length = 0
  memberSelects.length = 0
  inviteEmails.length = 0
  updateRoleResult = undefined
  removeResult = undefined
  activateResult = undefined
  inviteEmailError = null
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `member-user-${++counter}`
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
  return auth.current!.mint(userId)
}

function seedOtherMember(role: 'owner' | 'admin' | 'member', status = 'active', email?: string) {
  const userId = status === 'invited' ? null : `member-user-${++counter}`
  const row = {
    id: `member-row-${counter + 1000}`,
    org_id: 'org-a',
    user_id: userId,
    email: email ?? `${counter}-target@example.com`,
    role,
    status,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
  if (userId) tables.profiles.push({ id: userId, org_id: 'org-a', email: row.email })
  tables.organization_members.push(row)
  return row
}

function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', token: string | null, init?: { body?: Record<string, unknown>; query?: string }) {
  return ROUTE[method](new NextRequest(`https://app.test/api/v1/organizations/members${init?.query ?? ''}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  }), { params: Promise.resolve({}) })
}

describe('GET /api/v1/organizations/members', () => {
  test('needs sign-in', async () => {
    expect((await call('GET', null)).status).toBe(401)
  })

  test('any active member can list; every row carries the auth-user id and status; pending invitations have userId null', async () => {
    const token = await signIn('member')
    seedOtherMember('admin', 'active', 'alice@example.com')
    seedOtherMember('member', 'invited', 'pending@example.com')
    const res = await call('GET', token)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data.pagination.total).toBe(3)
    const byEmail = new Map<string, Row>(body.data.data.map((m: Row) => [m.email, m]))
    const alice = byEmail.get('alice@example.com')!
    expect(alice.userId).toBe(tables.organization_members.find(r => r.email === 'alice@example.com')!.user_id)
    expect(alice.status).toBe('active')
    const pending = byEmail.get('pending@example.com')!
    expect(pending.userId).toBeNull()
    expect(pending.status).toBe('invited')
  })

  // organization_members.user_id references auth.users, not profiles, so PostgREST has no
  // relationship to embed. An embed made this route 500 on the real database and the sign-in
  // then dropped the user back on the login page.
  test('does not embed profiles through a foreign key; display names come from a separate profile read', async () => {
    const token = await signIn('member')
    seedOtherMember('admin', 'active', 'alice@example.com')
    const aliceUser = tables.organization_members.find(r => r.email === 'alice@example.com')!.user_id as string
    tables.profiles.push({ id: aliceUser, org_id: 'org-a', email: 'alice@example.com', display_name: 'Alice Ade', avatar_url: 'https://example.com/a.png' })
    const res = await call('GET', token)
    expect(res.status).toBe(200)
    expect(memberSelects.length).toBeGreaterThan(0)
    for (const select of memberSelects) expect(select).not.toContain('profiles')
    const body = await res.json()
    const alice = body.data.data.find((m: Row) => m.email === 'alice@example.com')
    expect(alice.displayName).toBe('Alice Ade')
    expect(alice.avatarUrl).toBe('https://example.com/a.png')
  })
})

describe('POST /api/v1/organizations/members (invite)', () => {
  test('needs sign-in', async () => {
    expect((await call('POST', null, { body: { email: 'x@example.com', role: 'member' } })).status).toBe(401)
  })

  test('plain members cannot invite', async () => {
    const token = await signIn('member')
    expect((await call('POST', token, { body: { email: 'x@example.com', role: 'member' } })).status).toBe(403)
  })

  test('invalid invite bodies are rejected', async () => {
    const token = await signIn('admin')
    expect((await call('POST', token, { body: { email: 'not-an-email', role: 'member' } })).status).toBe(400)
    // The invite schema deliberately omits 'owner': owner seats are granted by
    // role change, never minted by invitation through this API.
    expect((await call('POST', token, { body: { email: 'x@example.com', role: 'owner' } })).status).toBe(400)
  })

  test('admin invites a brand-new email: actor-bound RPC creates the invitation and the provider email is sent', async () => {
    const token = await signIn('admin')
    const res = await call('POST', token, { body: { email: 'New.Person@Example.com', role: 'member' } })
    expect(res.status).toBe(201)
    expect(rpcCalls.some(c => c.name === 'create_organization_invitation_within_limit')).toBe(true)
    const invite = rpcCalls.find(c => c.name === 'create_organization_invitation_within_limit')!
    expect(invite.args.p_email).toBe('new.person@example.com')
    expect(invite.args.p_role).toBe('member')
    expect(invite.args.p_actor_user_id).toBeTruthy()
    expect(inviteEmails).toEqual(['new.person@example.com'])
    const body = await res.json()
    expect(body.data.status).toBe('invited')
    expect(body.data.user_id).toBeNull()
  })

  test('admin inviting an existing LaylaFlow user activates them through the bound RPC and sends no email', async () => {
    const token = await signIn('admin')
    const target = seedOtherMember('member', 'invited', 'exists@example.com')
    // Make an existing profile for the target email (a signed-up user).
    tables.profiles.push({ id: 'user-existing', org_id: 'org-other', email: 'exists@example.com' })
    activateResult = { data: { id: target.id, role: 'member', status: 'active' }, error: null }
    const res = await call('POST', token, { body: { email: 'exists@example.com', role: 'member' } })
    expect(res.status).toBe(201)
    const activate = rpcCalls.find(c => c.name === 'activate_existing_organization_member_within_limit')!
    expect(activate.args.p_user_id).toBe('user-existing')
    expect(activate.args.p_actor_user_id).toBe(tables.organization_members.find(r => r.role === 'admin' && r.status === 'active')?.user_id)
    expect(inviteEmails).toEqual([])
    // The pending invite row was consumed by activation, not duplicated.
    expect(tables.organization_members.filter(r => r.email === 'exists@example.com')).toHaveLength(1)
  })

  test('email delivery failure is a 503, the message stays generic, and the invitation row survives for retry', async () => {
    const token = await signIn('admin')
    inviteEmailError = { message: 'SMTP relay 554 mail.example.com [internal relay host r1.int] refused' }
    const res = await call('POST', token, { body: { email: 'bounce@example.com', role: 'member' } })
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.error).toBe('Failed to invite member')
    expect(JSON.stringify(body)).not.toContain('r1.int')
    expect(tables.organization_members.some(r => r.email === 'bounce@example.com' && r.status === 'invited')).toBe(true)
  })
})

describe('PATCH /api/v1/organizations/members (role change)', () => {
  test('needs sign-in and an admin or owner', async () => {
    expect((await call('PATCH', null, { body: { userId: 'u', role: 'admin' } })).status).toBe(401)
    expect((await call('PATCH', await signIn('member'), { body: { userId: 'u', role: 'admin' } })).status).toBe(403)
  })

  test('a missing or self target is rejected', async () => {
    const token = await signIn('admin')
    const selfId = tables.organization_members[0].user_id
    expect((await call('PATCH', token, { body: { role: 'admin' } })).status).toBe(400)
    expect((await call('PATCH', token, { body: { userId: selfId, role: 'admin' } })).status).toBe(400)
    expect(rpcCalls).toHaveLength(0)
  })

  test('admin changes a member role: the actor-bound RPC receives the auth-user uuid, not the row id', async () => {
    const token = await signIn('admin')
    const target = seedOtherMember('member')
    updateRoleResult = { data: { id: target.id, userId: target.user_id, role: 'admin', status: 'active' }, error: null }
    const res = await call('PATCH', token, { body: { userId: target.user_id, role: 'admin' } })
    expect(res.status).toBe(200)
    const rpc = rpcCalls.find(c => c.name === 'update_organization_member_role')!
    expect(rpc.args.p_user_id).toBe(target.user_id)
    expect(rpc.args.p_user_id).not.toBe(target.id)
    expect(rpc.args.p_actor_user_id).toBe(tables.organization_members.find(r => r.role === 'admin')!.user_id)
    expect(rpc.args.p_role).toBe('admin')
    expect((await res.json()).data.role).toBe('admin')
  })

  test('an unknown target is a 404', async () => {
    const token = await signIn('admin')
    const res = await call('PATCH', token, { body: { userId: 'user-nobody', role: 'admin' } })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Member not found in this organization')
  })

  test('an admin cannot change an owner or promote to owner; an owner can demote another owner', async () => {
    const adminToken = await signIn('admin')
    const owner = seedOtherMember('owner')
    const member = seedOtherMember('member')
    expect((await call('PATCH', adminToken, { body: { userId: owner.user_id, role: 'admin' } })).status).toBe(403)
    expect((await call('PATCH', adminToken, { body: { userId: member.user_id, role: 'owner' } })).status).toBe(403)
    expect(rpcCalls).toHaveLength(0)
    // An owner demoting the OTHER owner always leaves at least one owner
    // (self-role-change is refused earlier), so the request proceeds to the
    // actor-bound RPC, which re-checks every rule at the database boundary.
    const ownerToken = await signIn('owner')
    updateRoleResult = { data: { id: owner.id, role: 'admin', status: 'active' }, error: null }
    expect((await call('PATCH', ownerToken, { body: { userId: owner.user_id, role: 'admin' } })).status).toBe(200)
  })

  test('RPC failures surface only membership-safe messages', async () => {
    const token = await signIn('admin')
    const target = seedOtherMember('member')
    updateRoleResult = { data: null, error: { message: 'User already belongs to another organization' } }
    expect((await (await call('PATCH', token, { body: { userId: target.user_id, role: 'admin' } })).json()).error).toBe('User already belongs to another organization')
    updateRoleResult = { data: null, error: { message: 'relation update_role_fn: internal detail SECRET-TOKEN-VALUE' } }
    const res = await call('PATCH', token, { body: { userId: target.user_id, role: 'admin' } })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Failed to update role')
    expect(JSON.stringify(body)).not.toContain('SECRET-TOKEN-VALUE')
  })
})

describe('DELETE /api/v1/organizations/members (removal)', () => {
  test('needs sign-in and an admin or owner', async () => {
    expect((await call('DELETE', null, { query: '?userId=u' })).status).toBe(401)
    expect((await call('DELETE', await signIn('member'), { query: '?userId=u' })).status).toBe(403)
  })

  test('missing query parameter is rejected', async () => {
    expect((await call('DELETE', await signIn('admin'))).status).toBe(400)
  })

  test('admin removes a member through the actor-bound RPC', async () => {
    const token = await signIn('admin')
    const target = seedOtherMember('member')
    removeResult = { data: null, error: null }
    const res = await call('DELETE', token, { query: `?userId=${target.user_id}` })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ removed: true })
    const rpc = rpcCalls.find(c => c.name === 'remove_organization_member')!
    expect(rpc.args.p_user_id).toBe(target.user_id)
    expect(rpc.args.p_actor_user_id).toBe(tables.organization_members.find(r => r.role === 'admin')!.user_id)
  })

  test('self-removal, unknown targets and owner removal by an admin are refused', async () => {
    const token = await signIn('admin')
    const selfId = tables.organization_members[0].user_id
    expect((await call('DELETE', token, { query: `?userId=${selfId}` })).status).toBe(400)
    expect((await call('DELETE', token, { query: '?userId=user-nobody' })).status).toBe(404)
    const owner = seedOtherMember('owner')
    expect((await call('DELETE', token, { query: `?userId=${owner.user_id}` })).status).toBe(403)
    expect(rpcCalls).toHaveLength(0)
  })
})
