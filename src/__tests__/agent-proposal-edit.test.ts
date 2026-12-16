import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'

// Behaviour tests for editing a pending agent action. The route and its checks run for real.
// The database function is simulated through the fake's rpc hook, and its SQL guards are checked
// by reading the migration (the disposable database suite covers execution).

const tables: Tables = {}
let rpcResult: ((name: string, args: Row) => { data: unknown; error: null | { message: string } } | undefined) | undefined
const rpcCalls: Array<{ name: string; args: Row }> = []
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    rpcCalls.push({ name, args })
    return rpcResult ? rpcResult(name, args) : undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
let auth: Awaited<ReturnType<typeof startSessionAuth>>
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let EDIT: { POST: H }

const PID = '00000000-0000-4000-8000-0000000000b1'
const OTHER_PID = '00000000-0000-4000-8000-0000000000b2'
const HASH = 'a'.repeat(64)

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  EDIT = (await import('@/app/api/v1/ai/agent/proposals/[id]/edit/route')) as unknown as { POST: H }
})

afterAll(() => {
  auth.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

function proposal(overrides: Row = {}): Row {
  return {
    id: PID,
    org_id: 'org-a',
    integration_id: 'github',
    operation: 'create_issue',
    action_payload: { arguments: { owner: 'acme', repo: 'web', title: 'Old title' }, credentialId: 'cred-1' },
    payload_sha256: HASH,
    status: 'pending',
    ...overrides,
  }
}

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  rpcCalls.length = 0
  rpcResult = undefined
  Object.assign(tables, {
    profiles: [],
    organization_members: [],
    organizations: [
      { id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null },
      { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null },
    ],
    agent_action_proposals: [proposal()],
  })
})

let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member' | 'viewer', orgId = 'org-a') {
  const id = `user-${++counter}`
  tables.profiles.push({ id, org_id: orgId, email: `${id}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: id, status: 'active', role, email: `${id}@example.com` })
  return auth.mint(id)
}

const edit = (token: string, id: string, body: unknown) =>
  EDIT.POST(
    new NextRequest(`https://app.test/api/v1/ai/agent/proposals/${id}/edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  )

const validEdit = { payloadSha256: HASH, arguments: { owner: 'acme', repo: 'web', title: 'Corrected title' } }

describe('editing a pending agent action', () => {
  test('an owner corrects the arguments and the edit is passed to the database with the hash the reviewer saw', async () => {
    rpcResult = () => ({ data: { id: PID, status: 'pending', payload_sha256: 'b'.repeat(64), edit_count: 1, execution_started: false }, error: null })
    const token = await signIn('owner')
    const response = await edit(token, PID, validEdit)
    expect(response.status).toBe(200)
    const call = rpcCalls.find(c => c.name === 'edit_agent_action_proposal')
    expect(call?.args).toMatchObject({ p_proposal_id: PID, p_org_id: 'org-a', p_expected_payload_sha256: HASH })
    const payload = call?.args.p_new_action_payload as Record<string, unknown>
    expect(payload.arguments).toEqual({ owner: 'acme', repo: 'web', title: 'Corrected title' })
    expect(payload.credentialId).toBe('cred-1')
    expect(response.status).toBe(200)
    const body = await response.json() as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ status: 'pending', execution_started: false })
  })

  test('an admin can edit', async () => {
    rpcResult = () => ({ data: { id: PID, status: 'pending', payload_sha256: 'c'.repeat(64) }, error: null })
    const token = await signIn('admin')
    expect((await edit(token, PID, validEdit)).status).toBe(200)
  })

  test('a member cannot edit a proposal, and nothing reaches the database', async () => {
    const token = await signIn('member')
    expect((await edit(token, PID, validEdit)).status).toBe(403)
    expect(rpcCalls.some(c => c.name === 'edit_agent_action_proposal')).toBe(false)
  })

  test('a viewer cannot edit a proposal', async () => {
    const token = await signIn('viewer')
    expect((await edit(token, PID, validEdit)).status).toBe(403)
  })

  test('arguments that break the operation schema are refused before the database is called', async () => {
    const token = await signIn('owner')
    const response = await edit(token, PID, { payloadSha256: HASH, arguments: { owner: 'acme', repo: 'web' } })
    expect(response.status).toBe(400)
    expect(rpcCalls.some(c => c.name === 'edit_agent_action_proposal')).toBe(false)
  })

  test('an operation that is not enabled for agent execution cannot be edited into use', async () => {
    tables.agent_action_proposals = [proposal({ integration_id: 'slack', operation: 'post_message' })]
    const token = await signIn('owner')
    const response = await edit(token, PID, { payloadSha256: HASH, arguments: { owner: 'acme', repo: 'web', title: 'x' } })
    expect(response.status).toBe(403)
    expect(rpcCalls.some(c => c.name === 'edit_agent_action_proposal')).toBe(false)
  })

  test('a proposal that is no longer pending cannot be edited', async () => {
    tables.agent_action_proposals = [proposal({ status: 'approved' })]
    const token = await signIn('owner')
    expect((await edit(token, PID, validEdit)).status).toBe(400)
    expect(rpcCalls.some(c => c.name === 'edit_agent_action_proposal')).toBe(false)
  })

  test('an edit based on a stale hash is refused, so the reviewer cannot change something they did not see', async () => {
    rpcResult = () => ({ data: { error: 'payload_hash_mismatch' }, error: null })
    const token = await signIn('owner')
    const response = await edit(token, PID, validEdit)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('changed') })
  })

  test('an edit that changes nothing is refused', async () => {
    rpcResult = () => ({ data: { error: 'payload_unchanged' }, error: null })
    const token = await signIn('owner')
    expect((await edit(token, PID, validEdit)).status).toBe(400)
  })

  test('an approved or rejected decision is never reopened by an edit', async () => {
    rpcResult = () => ({ data: { error: 'proposal_not_pending', status: 'approved' }, error: null })
    const token = await signIn('owner')
    expect((await edit(token, PID, validEdit)).status).toBe(400)
  })

  test('a proposal from another organization is not found', async () => {
    const token = await signIn('owner', 'org-b')
    expect((await edit(token, PID, validEdit)).status).toBe(404)
    expect(rpcCalls.some(c => c.name === 'edit_agent_action_proposal')).toBe(false)
  })

  test('an unknown proposal id is not found', async () => {
    const token = await signIn('owner')
    expect((await edit(token, OTHER_PID, validEdit)).status).toBe(404)
  })

  test('a malformed hash is refused before any lookup', async () => {
    const token = await signIn('owner')
    expect((await edit(token, PID, { payloadSha256: 'not-a-hash', arguments: {} })).status).toBe(400)
    expect(rpcCalls).toHaveLength(0)
  })
})

describe('the edit migration keeps its guards', () => {
  const sql = readFileSync('supabase/migrations/0250_agent_proposal_edit.sql', 'utf8')

  test('the function is callable only by the service role', () => {
    expect(sql).toContain("coalesce(auth.role(), '') <> 'service_role'")
    expect(sql).toContain('to service_role')
    expect(sql).toMatch(/revoke all on function public\.edit_agent_action_proposal[^;]*from public, anon, authenticated/)
  })

  test('only a pending, unexpired proposal with the expected hash is edited', () => {
    expect(sql).toContain("proposal_row.status <> 'pending'")
    expect(sql).toContain('proposal_row.expires_at <= now()')
    expect(sql).toContain('proposal_row.payload_sha256 <> p_expected_payload_sha256')
  })

  test('the new hash is computed on the server with the same rule as the insert, and the edit clears any review', () => {
    expect(sql).toContain("encode(extensions.digest(convert_to(p_new_action_payload::text, 'UTF8'), 'sha256'), 'hex')")
    expect(sql).toContain('reviewed_by = null')
    expect(sql).toContain('self_approved = false')
    expect(sql).toContain("'status', 'pending'")
  })
})

import { restoreRedactedPlaceholders, UnrestorableRedactionError } from '@/services/agent-proposal-edit'

describe('redacted placeholders in an edit', () => {
  test('a placeholder is replaced with the stored value, and real edits are kept', () => {
    const stored = { owner: 'acme', token: 'sk-real-value', nested: { secret: 'real' }, tags: ['a', 'b'] }
    const submitted = { owner: 'acme', token: '[REDACTED]', nested: { secret: '[REDACTED]' }, tags: ['a', 'c'] }
    expect(restoreRedactedPlaceholders(submitted, stored)).toEqual({ owner: 'acme', token: 'sk-real-value', nested: { secret: 'real' }, tags: ['a', 'c'] })
  })

  test('a placeholder with no stored value is refused, so it is never saved as data', () => {
    expect(() => restoreRedactedPlaceholders({ token: '[REDACTED]' }, {})).toThrow(UnrestorableRedactionError)
    expect(() => restoreRedactedPlaceholders({ items: ['[REDACTED]'] }, { items: [] })).toThrow(UnrestorableRedactionError)
  })

  test('the route saves the stored value when the reviewer left a placeholder in place', async () => {
    rpcResult = () => ({ data: { id: PID, status: 'pending', payload_sha256: 'd'.repeat(64) }, error: null })
    const token = await signIn('owner')
    const response = await edit(token, PID, { payloadSha256: HASH, arguments: { owner: 'acme', repo: 'web', title: '[REDACTED]' } })
    expect(response.status).toBe(200)
    const call = rpcCalls.find(c => c.name === 'edit_agent_action_proposal')
    expect((call?.args.p_new_action_payload as { arguments: Record<string, unknown> }).arguments.title).toBe('Old title')
  })

  test('the route refuses a placeholder that has nothing stored to restore', async () => {
    const token = await signIn('owner')
    const response = await edit(token, PID, { payloadSha256: HASH, arguments: { owner: 'acme', repo: 'web', title: 'x', body: '[REDACTED]' } })
    expect(response.status).toBe(400)
    expect(rpcCalls.some(c => c.name === 'edit_agent_action_proposal')).toBe(false)
  })
})
