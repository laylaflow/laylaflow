import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import * as ROUTE from '@/app/api/v1/organizations/members/status/route'
import * as MEMBERS from '@/app/api/v1/organizations/members/route'

// Route-level tests for POST /api/v1/organizations/members/status — suspend
// and reactivate. Suspension has existed in the schema since the first
// migration and both auth paths require an active membership, so a suspended
// member loses access immediately; these tests pin that behavior too.

const original = {
  from: (supabaseAdmin as any).from,
  rpc: (supabaseAdmin as any).rpc,
}
const tables: Tables = {}
const auth = { current: null as Awaited<ReturnType<typeof startSessionAuth>> | null }
const rpcCalls: Array<{ name: string; args: Row }> = []
let statusResult: { data: unknown; error: null | { message: string } } | undefined

beforeAll(async () => {
  auth.current = await startSessionAuth()
  const fake = createFakeDb(tables, {
    rpc(name, args) {
      rpcCalls.push({ name, args })
      if (name === 'set_organization_member_status') return statusResult
      return undefined
    },
  })
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
})
afterAll(() => {
  auth.current?.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [] })
  rpcCalls.length = 0
  statusResult = undefined
})

async function signIn(role: 'owner' | 'admin' | 'member', overrides: { status?: string; orgId?: string } = {}) {
  const userId = `status-user-${++counter}`
  const orgId = overrides.orgId ?? 'org-a'
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({
    id: `member-row-${counter}`,
    org_id: orgId,
    user_id: userId,
    email: `${userId}@example.com`,
    role,
    status: overrides.status ?? 'active',
  })
  return auth.current!.mint(userId)
}

function seedMember(role: 'owner' | 'admin' | 'member', status = 'active') {
  const userId = `status-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
  const row = {
    id: `member-row-${counter}`,
    org_id: 'org-a',
    user_id: userId,
    email: `${userId}@example.com`,
    role,
    status,
  }
  tables.organization_members.push(row)
  return row
}

function post(token: string | null, body?: Record<string, unknown>) {
  return ROUTE.POST(new NextRequest('https://app.test/api/v1/organizations/members/status', {
    method: 'POST',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }), { params: Promise.resolve({}) })
}

describe('POST /api/v1/organizations/members/status', () => {
  test('needs sign-in and an admin or owner', async () => {
    expect((await post(null, { userId: 'u', action: 'suspend' })).status).toBe(401)
    expect((await post(await signIn('member'), { userId: 'u', action: 'suspend' })).status).toBe(403)
  })

  test('invalid bodies are rejected', async () => {
    const token = await signIn('admin')
    expect((await post(token)).status).toBe(400)
    expect((await post(token, { userId: 'u' })).status).toBe(400)
    expect((await post(token, { userId: 'u', action: 'delete' })).status).toBe(400)
  })

  test('self-suspension is refused without calling the database', async () => {
    const token = await signIn('admin')
    const selfId = tables.organization_members.find(r => r.role === 'admin')!.user_id as string
    expect((await post(token, { userId: selfId, action: 'suspend' })).status).toBe(400)
    expect(rpcCalls).toHaveLength(0)
  })

  test('an admin suspends and reactivates a member through the actor-bound RPC', async () => {
    const token = await signIn('admin')
    const target = seedMember('member')
    statusResult = { data: { ...target, status: 'suspended' }, error: null }

    const suspendRes = await post(token, { userId: target.user_id, action: 'suspend' })
    expect(suspendRes.status).toBe(200)
    const rpc = rpcCalls[rpcCalls.length - 1]
    expect(rpc.name).toBe('set_organization_member_status')
    expect(rpc.args.p_user_id).toBe(target.user_id)
    expect(rpc.args.p_status).toBe('suspended')
    expect((await suspendRes.json()).data.status).toBe('suspended')

    statusResult = { data: { ...target, status: 'active' }, error: null }
    const reactivateRes = await post(token, { userId: target.user_id, action: 'reactivate' })
    expect(reactivateRes.status).toBe(200)
    expect(rpcCalls[rpcCalls.length - 1].args.p_status).toBe('active')
  })

  test('an admin cannot change an owner and unknown members are 400 with the safe message', async () => {
    const token = await signIn('admin')
    const owner = seedMember('owner')
    statusResult = { data: null, error: { message: "Only the organization owner can change another owner's status" } }
    const res = await post(token, { userId: owner.user_id, action: 'suspend' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("Only the organization owner can change another owner's status")

    statusResult = { data: null, error: { message: 'Member not found' } }
    expect((await post(token, { userId: 'user-nobody', action: 'suspend' })).status).toBe(400)
  })

  test('unsafe RPC errors never leak their detail', async () => {
    const token = await signIn('admin')
    const target = seedMember('member')
    statusResult = { data: null, error: { message: 'relation set_status_fn: internal detail SECRET-STATUS' } }
    const res = await post(token, { userId: target.user_id, action: 'suspend' })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Failed to change member status')
    expect(JSON.stringify(body)).not.toContain('SECRET-STATUS')
  })
})

describe('suspension revokes access at the auth boundary', () => {
  test('a suspended member cannot authenticate to any route, even a read', async () => {
    const token = await signIn('member', { status: 'suspended' })
    const res = await MEMBERS.GET(new NextRequest('https://app.test/api/v1/organizations/members', {
      headers: { authorization: `Bearer ${token}` },
    }), { params: Promise.resolve({}) })
    expect(res.status).toBe(401)
  })

  test('a suspended member of a different organization is equally refused', async () => {
    const token = await signIn('admin', { status: 'suspended', orgId: 'org-b' })
    const res = await MEMBERS.GET(new NextRequest('https://app.test/api/v1/organizations/members', {
      headers: { authorization: `Bearer ${token}` },
    }), { params: Promise.resolve({}) })
    expect(res.status).toBe(401)
  })
})
