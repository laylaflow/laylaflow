import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'

// Real route, real JWT/membership checks. The database is in memory, so the rule itself (SQL) is proven by
// scripts/test-agent-proposals-sql.sh; here we check how the route reports it and what the list shows.
const tables: Tables = {}
let rpcCalls: Array<{ name: string; args: Row }> = []
let rpcResult: Row = {}
const fake = createFakeDb(tables, { rpc: (name, args) => { rpcCalls.push({ name, args }); if (name === 'resolve_agent_action_proposal') return { data: rpcResult, error: null }; if (name === 'claim_agent_action_proposal_execution') return { data: claimResult, error: null }; if (name === 'revoke_agent_action_proposal') return { data: revokeResult, error: null }; return undefined } })
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
let auth: Awaited<ReturnType<typeof startSessionAuth>>
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let PATCH: H
let EXECUTE: H
let REVOKE: H
let claimResult: Row = {}
let revokeResult: Row = {}
const ID = '11111111-1111-4111-8111-111111111111'
const HASH = 'a'.repeat(64)
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  PATCH = (await import('@/app/api/v1/ai/agent/proposals/[id]/route')).PATCH as unknown as H
  EXECUTE = (await import('@/app/api/v1/ai/agent/proposals/[id]/execute/route')).POST as unknown as H
  REVOKE = (await import('@/app/api/v1/ai/agent/proposals/[id]/revoke/route')).POST as unknown as H
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], audit_logs: [], api_tokens: [], ai_agent_settings: [], agent_action_proposals: [{ id: ID, org_id: 'org-a', integration_id: 'github', operation: 'create_issue', action_payload: { arguments: { owner: 'acme', repo: 'site', title: 't' } } }] })
  rpcCalls = []; rpcResult = {}; claimResult = {}; revokeResult = {}
})
let counter = 0
async function signIn(role: 'owner' | 'admin' | 'member') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: 'org-a', user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { token: await auth.mint(userId), userId }
}
const revoke = (token: string, payloadSha256: unknown = HASH) => REVOKE(new NextRequest(`https://app.test/api/v1/ai/agent/proposals/${ID}/revoke`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ payloadSha256 }) }), { params: Promise.resolve({ id: ID }) })
const decide = (token: string, status: string) => PATCH(new NextRequest(`https://app.test/api/v1/ai/agent/proposals/${ID}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ status, payloadSha256: HASH }) }), { params: Promise.resolve({ id: ID }) })

describe('second reviewer for agent action proposals', () => {
  test('the reviewer is the signed-in user, so the database can compare them with the proposer', async () => {
    const { token, userId } = await signIn('admin')
    rpcResult = { id: ID, status: 'approved', self_approved: false }
    expect((await decide(token, 'approved')).status).toBe(200)
    expect(rpcCalls.find(c => c.name === 'resolve_agent_action_proposal')!.args).toMatchObject({ p_reviewer_id: userId, p_org_id: 'org-a', p_status: 'approved' })
  })
  test('the refusal is a 403 with a message saying what to do, and nothing is reported as approved', async () => {
    const { token } = await signIn('admin')
    rpcResult = { error: 'different_reviewer_required' }
    const res = await decide(token, 'approved')
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error).toContain('another owner or admin must approve')
    expect(body.error).toContain('still reject')
    expect(JSON.stringify(body)).not.toContain('different_reviewer_required')
  })
  test('a self-approved decision tells the caller it was recorded as such', async () => {
    const { token } = await signIn('owner')
    rpcResult = { id: ID, status: 'approved', self_approved: true }
    const body = await (await decide(token, 'approved')).json()
    expect(body.data.self_approved).toBe(true)
    expect(body.data.executionStarted).toBe(false)
  })
  test('members cannot decide at all, and the database is not asked', async () => {
    const { token } = await signIn('member')
    expect((await decide(token, 'approved')).status).toBe(403)
    expect(rpcCalls).toHaveLength(0)
  })
  test('the list returns the self-approved flag, and the page tells people about both cases', () => {
    expect(read('src/app/api/v1/ai/agent/proposals/route.ts')).toContain('self_approved')
    const page = read('src/components/agents/agent-playground-page.tsx')
    expect(page).toContain('data-testid="own-proposal-hint"')
    expect(page).toContain('proposal.requested_by === user.id')
    expect(page).toContain('data-testid="self-approved-note"')
  })
  test('the migration compares the proposer with the reviewer, counts only active owners/admins, never blocks rejecting, and stays service-role only', () => {
    const sql = read('supabase/migrations/0086_agent_proposal_second_reviewer.sql')
    expect(sql).toContain("p_status = 'approved' and proposal_row.requested_by = p_reviewer_id")
    expect(sql).toContain("m.status = 'active' and m.role in ('owner','admin') and m.user_id <> p_reviewer_id")
    expect(sql).toContain('different_reviewer_required')
    expect(sql).toContain('to service_role')
    expect(sql).toContain('from public, anon, authenticated')
  })
  test('executing: the proposer is refused with a plain 403 and nothing is run', async () => {
    const { token, userId } = await signIn('admin')
    claimResult = { error: 'different_executor_required' }
    let providerCalls = 0
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => { providerCalls++; return new Response('{}') }) as unknown as typeof fetch
    const res = await EXECUTE(new NextRequest(`https://app.test/api/v1/ai/agent/proposals/${ID}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ payloadSha256: HASH }) }), { params: Promise.resolve({ id: ID }) })
    globalThis.fetch = realFetch
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error).toContain('another owner or admin must execute it')
    expect(JSON.stringify(body)).not.toContain('different_executor_required')
    expect(providerCalls).toBe(0)
    expect(rpcCalls.find(c => c.name === 'claim_agent_action_proposal_execution')!.args).toMatchObject({ p_executor_id: userId })
    expect(rpcCalls.some(c => c.name === 'finish_agent_action_proposal_execution')).toBe(false)
  })
  test('executing: members are refused before the database is asked', async () => {
    const { token } = await signIn('member')
    const res = await EXECUTE(new NextRequest(`https://app.test/api/v1/ai/agent/proposals/${ID}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ payloadSha256: HASH }) }), { params: Promise.resolve({ id: ID }) })
    expect(res.status).toBe(403)
    expect(rpcCalls).toHaveLength(0)
  })
  test('revocation passes the authenticated actor, organization and expected hash to the atomic RPC', async () => {
    const { token, userId } = await signIn('admin')
    revokeResult = { id: ID, status: 'cancelled', payload_sha256: HASH, execution_started: false }
    const response = await revoke(token)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.status).toBe('cancelled')
    expect(body.data.executionStarted).toBe(false)
    expect(body.data.message).toContain('can no longer be executed')
    expect(rpcCalls).toEqual([{ name: 'revoke_agent_action_proposal', args: { p_proposal_id: ID, p_org_id: 'org-a', p_actor_id: userId, p_expected_payload_sha256: HASH } }])
  })
  test('members cannot revoke and malformed hashes are rejected before the RPC', async () => {
    const { token } = await signIn('member')
    expect((await revoke(token)).status).toBe(403)
    const { token: adminToken } = await signIn('admin')
    expect((await revoke(adminToken, 'bad-hash')).status).toBe(400)
    expect(rpcCalls).toHaveLength(0)
  })
  test('revocation refuses a proposal whose execution has already been claimed', async () => {
    const { token } = await signIn('owner')
    revokeResult = { error: 'execution_already_claimed', execution_status: 'running' }
    const response = await revoke(token)
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('already been claimed')
    expect(rpcCalls[0].name).toBe('revoke_agent_action_proposal')
  })
  test('revocation migration locks the proposal, fences execution state, and appends a metadata-only event', () => {
    const sql = read('supabase/migrations/0124_agent_action_proposal_revocation.sql')
    expect(sql).toContain('for update')
    expect(sql).toContain("proposal_row.status <> 'approved'")
    expect(sql).toContain("proposal_row.execution_status <> 'not_started'")
    expect(sql).toContain("set status = 'cancelled'")
    expect(sql).toContain("'revoked'")
    expect(sql).toContain("'PROPOSAL_REVOKED'")
    expect(sql).toContain('revoke all on function public.revoke_agent_action_proposal')
    expect(sql).toContain('to service_role')
    const page = read('src/components/agents/agent-playground-page.tsx')
    expect(page).toContain('/revoke')
    expect(page).toContain('Revoke approval')
    expect(page).toContain('Revoked action proposals')
  })
  test('the execute migration refuses the proposer only, only when another active owner/admin exists, before the claim changes anything', () => {
    const sql = read('supabase/migrations/0090_agent_proposal_second_executor.sql')
    expect(sql).toContain('proposal_row.requested_by = p_executor_id')
    expect(sql).toContain("m.status = 'active' and m.role in ('owner','admin') and m.user_id <> p_executor_id")
    expect(sql.indexOf('different_executor_required')).toBeLessThan(sql.indexOf("set execution_status='running'"))
    expect(sql).toContain('to service_role')
    expect(read('src/components/agents/agent-playground-page.tsx')).toContain('data-testid="own-execute-hint"')
  })
})
