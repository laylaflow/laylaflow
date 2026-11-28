import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as ROUTE from '@/app/api/v1/organizations/members/invites/route'

// Route-level tests for /api/v1/organizations/members/invites — resend and
// revoke of PENDING invitations (organization_members rows with status
// 'invited' and no user). Active members are addressed through the member
// routes, never through here.

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
  inviteUserByEmail: (supabaseAdmin as any).auth.admin.inviteUserByEmail,
  generateLink: (supabaseAdmin as any).auth.admin.generateLink,
}
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
const rpcCalls: Array<{ name: string; args: Row }> = []
const inviteEmails: string[] = []
const generatedLinks: string[] = []
let inviteEmailError: { message: string; status?: number } | null = null
let generateLinkError: { message: string } | null = null

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables, {
    rpc(name, args) {
      rpcCalls.push({ name, args })
      if (name === 'refresh_organization_invitation') return refreshResult
      return undefined
    },
  })
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  ;(supabaseAdmin as any).auth.admin.inviteUserByEmail = async (email: string) => {
    inviteEmails.push(email)
    if (inviteEmailError) return { data: null, error: inviteEmailError }
    return { data: {}, error: null }
  }
  ;(supabaseAdmin as any).auth.admin.generateLink = async (opts: { email: string }) => {
    generatedLinks.push(opts.email)
    if (generateLinkError) return { data: null, error: generateLinkError }
    return { data: { properties: { action_link: `https://supabase.test/invite?token=hand-${generatedLinks.length}` }, user: { email: opts.email } }, error: null }
  }
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  ;(supabaseAdmin as any).auth.admin.inviteUserByEmail = original.inviteUserByEmail
  ;(supabaseAdmin as any).auth.admin.generateLink = original.generateLink
})

let refreshResult: { data: unknown; error: null | { message: string } } | undefined

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [] })
  rpcCalls.length = 0
  inviteEmails.length = 0
  generatedLinks.length = 0
  inviteEmailError = null
  generateLinkError = null
  refreshResult = undefined
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `invites-user-${++counter}`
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

function seedInvite(overrides: Partial<Row> = {}) {
  const row = {
    id: `member-invite-${++counter}`,
    org_id: 'org-a',
    user_id: null,
    email: `pending-${counter}@example.com`,
    role: 'member',
    status: 'invited',
    expires_at: new Date(Date.now() + 10 * 86_400_000).toISOString(),
    ...overrides,
  }
  tables.organization_members.push(row)
  return row
}

function post(token: string | null, body?: Record<string, unknown>) {
  return ROUTE.POST(new NextRequest('https://app.test/api/v1/organizations/members/invites', {
    method: 'POST',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }), { params: Promise.resolve({}) })
}

function del(token: string | null, inviteId?: string) {
  return ROUTE.DELETE(new NextRequest(`https://app.test/api/v1/organizations/members/invites${inviteId ? `?inviteId=${inviteId}` : ''}`, {
    method: 'DELETE',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  }), { params: Promise.resolve({}) })
}

describe('POST /api/v1/organizations/members/invites (resend)', () => {
  test('needs sign-in and an admin or owner', async () => {
    expect((await post(null, { inviteId: 'member-invite-1' })).status).toBe(401)
    expect((await post(await signIn('member'), { inviteId: 'member-invite-1' })).status).toBe(403)
  })

  test('invalid bodies are rejected', async () => {
    const token = await signIn('admin')
    expect((await post(token)).status).toBe(400)
    expect((await post(token, {})).status).toBe(400)
    expect((await post(token, { inviteId: '' })).status).toBe(400)
  })

  test('resend re-arms the expiry through the bound RPC and re-sends the email', async () => {
    const token = await signIn('admin')
    const invite = seedInvite()
    refreshResult = { data: { ...invite }, error: null }
    const res = await post(token, { inviteId: invite.id })
    expect(res.status).toBe(200)
    const rpc = rpcCalls.find(c => c.name === 'refresh_organization_invitation')!
    expect(rpc.args.p_invite_id).toBe(invite.id)
    expect(rpc.args.p_org_id).toBe('org-a')
    expect(inviteEmails).toEqual([invite.email])
    expect((await res.json()).data).toEqual({ resent: true })
  })

  test('a provider refusal because the auth user exists falls back to a generated invite link, shown once', async () => {
    const token = await signIn('admin')
    const invite = seedInvite()
    refreshResult = { data: { ...invite }, error: null }
    inviteEmailError = { message: 'User already registered', status: 422 }
    const res = await post(token, { inviteId: invite.id })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.resent).toBe(true)
    expect(body.data.inviteLink).toContain('https://supabase.test/invite?token=hand-')
    expect(generatedLinks).toEqual([invite.email])
    // The RPC still re-armed the clock exactly once.
    expect(rpcCalls.filter(c => c.name === 'refresh_organization_invitation')).toHaveLength(1)
  })

  test('a plain delivery failure stays a generic 503 with no provider detail', async () => {
    const token = await signIn('admin')
    const invite = seedInvite()
    refreshResult = { data: { ...invite }, error: null }
    inviteEmailError = { message: 'SMTP relay 554 [internal relay r7.int] refused' }
    const res = await post(token, { inviteId: invite.id })
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.error).toBe('Failed to resend invitation')
    expect(JSON.stringify(body)).not.toContain('r7.int')
    expect(generatedLinks).toHaveLength(0)
  })

  test('unknown invitations are 404 and owner invitations refuse admins', async () => {
    const token = await signIn('admin')
    refreshResult = { data: null, error: { message: 'Invitation not found' } }
    expect((await post(token, { inviteId: 'member-invite-none' })).status).toBe(404)

    refreshResult = { data: null, error: { message: 'only the organization owner can resend an owner invitation' } }
    const res = await post(token, { inviteId: 'member-invite-owner' })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('Only the organization owner can resend an owner invitation')
  })

  test('unsafe RPC errors never leak their detail', async () => {
    const token = await signIn('admin')
    refreshResult = { data: null, error: { message: 'relation refresh_fn: internal detail SECRET-XYZ' } }
    const res = await post(token, { inviteId: 'member-invite-1' })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Failed to resend invitation')
    expect(JSON.stringify(body)).not.toContain('SECRET-XYZ')
  })
})

describe('DELETE /api/v1/organizations/members/invites (revoke)', () => {
  test('needs sign-in, an admin or owner, and an inviteId', async () => {
    expect((await del(null, 'member-invite-1')).status).toBe(401)
    expect((await del(await signIn('member'), 'member-invite-1')).status).toBe(403)
    expect((await del(await signIn('admin'))).status).toBe(400)
  })

  test('an admin revokes a pending invitation and the row is gone', async () => {
    const token = await signIn('admin')
    const invite = seedInvite()
    const res = await del(token, invite.id)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ revoked: true })
    expect(tables.organization_members.some(r => r.id === invite.id)).toBe(false)
  })

  test('unknown invitations are 404, including rows in another organization', async () => {
    const token = await signIn('admin')
    seedInvite({ org_id: 'org-other' })
    expect((await del(token, 'member-invite-none')).status).toBe(404)
    const foreign = tables.organization_members.find(r => r.org_id === 'org-other')!
    expect((await del(token, foreign.id)).status).toBe(404)
    expect(tables.organization_members.some(r => r.id === foreign.id)).toBe(true)
  })

  test('only an owner revokes an owner invitation; active members are not addressable here', async () => {
    const token = await signIn('admin')
    const ownerInvite = seedInvite({ role: 'owner' })
    expect((await del(token, ownerInvite.id)).status).toBe(403)
    expect(tables.organization_members.some(r => r.id === ownerInvite.id)).toBe(true)

    const activeRow = {
      id: 'member-active-1',
      org_id: 'org-a',
      user_id: 'user-active-1',
      email: 'active@example.com',
      role: 'member',
      status: 'active',
    }
    tables.organization_members.push(activeRow)
    expect((await del(token, activeRow.id)).status).toBe(404)
    expect(tables.organization_members.some(r => r.id === activeRow.id)).toBe(true)

    const ownerToken = await signIn('owner')
    expect((await del(ownerToken, ownerInvite.id)).status).toBe(200)
    expect(tables.organization_members.some(r => r.id === ownerInvite.id)).toBe(false)
  })
})
