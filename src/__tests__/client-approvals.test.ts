import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin, TABLES } from '@/lib/db'
import {
  clientApprovalView,
  createClientApprovalLinkForOrg,
  hashClientLinkToken,
  keyedDetailHash,
  loadClientApprovalByToken,
} from '@/services/client-approvals'
import { GET, POST } from '@/app/api/client-approvals/[token]/route'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const KEY_HEX = 'c'.repeat(64)
const ORG = 'org-a'
const FUTURE = new Date(Date.now() + 60 * 60_000).toISOString()
const PAST = new Date(Date.now() - 60 * 60_000).toISOString()

describe('client approvals', () => {
  const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from
  const originalRpc = (supabaseAdmin as unknown as { rpc: unknown }).rpc
  const originalKey = process.env.CREDENTIAL_ENCRYPTION_KEY
  let tables: Record<string, FakeRow[]>
  let rpcCalls: Array<{ name: string; params: Record<string, unknown> }>
  let rpcResult: unknown
  let rpcError: unknown
  let counter = 0

  const approval = (overrides: FakeRow = {}): FakeRow => ({
    id: 'apr-1', execution_id: 'ex-1', org_id: ORG, node_id: 'approve', status: 'pending',
    expires_at: FUTURE, message: 'Please review this client intake.', request_data: {}, ...overrides,
  })
  const execution = (overrides: FakeRow = {}): FakeRow => ({
    id: 'ex-1', workflow_id: 'wf-1', project_id: 'proj-1', created_by: null, triggered_by: 'form',
    trigger_data: {
      fields: { name: 'Ada', amount: 120, note: 'Urgent', secret: 'x'.repeat(10) },
      files: [{ field: 'doc', name: 'id.pdf' }],
      submissionId: 'form-1',
    },
    ...overrides,
  })

  beforeEach(() => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = KEY_HEX
    counter += 1
    tables = {
      [TABLES.human_approvals]: [approval()],
      [TABLES.executions]: [execution()],
      client_approval_links: [],
      client_approval_decisions: [],
    }
    rpcCalls = []
    rpcResult = { should_resume: false, execution: null, approval: {} }
    rpcError = null
    const base = createFakeSupabaseFrom(tables)
    ;(supabaseAdmin as unknown as { from: unknown }).from = base
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = async (name: string, params: Record<string, unknown>) => {
      rpcCalls.push({ name, params })
      if (rpcError) return { data: null, error: rpcError }
      if (rpcResult && typeof rpcResult === 'object' && (rpcResult as FakeRow).error === undefined && params.p_status) {
        // Mirror the real resolver: the approval leaves 'pending' once decided.
        const row = tables[TABLES.human_approvals]?.find(r => r.id === params.p_approval_id)
        if (row) row.status = params.p_status
      }
      return { data: rpcResult, error: null }
    }
  })

  afterEach(() => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = originalFrom
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = originalRpc
    if (originalKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY
    else process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey
  })

  const requestFor = (token: string, ip: string, init?: RequestInit) => new Request(`https://app.example/api/client-approvals/${token}`, {
    ...init,
    headers: { 'x-forwarded-for': ip, ...(init?.headers as Record<string, string> | undefined) },
  })
  const ctxFor = (token: string) => ({ params: Promise.resolve({ token }) })
  const ip = () => `203.0.113.${counter}`

  describe('creating a link', () => {
    test('creates a link for a pending form approval and stores only the hash', async () => {
      const result = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
      const stored = tables.client_approval_links
      expect(stored).toHaveLength(1)
      expect(stored[0].token_hash).toBe(hashClientLinkToken(result.token))
      expect(JSON.stringify(stored[0])).not.toContain(result.token)
    })

    test('a second link replaces the first, so the earlier link stops working', async () => {
      const first = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      const second = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      expect(first.ok && second.ok).toBe(true)
      if (!first.ok || !second.ok) return
      expect(tables.client_approval_links).toHaveLength(1)
      expect(await loadClientApprovalByToken(first.token)).toBeNull()
      expect(await loadClientApprovalByToken(second.token)).not.toBeNull()
    })

    test('refuses runs that were not started by a form', async () => {
      tables[TABLES.executions] = [execution({ triggered_by: 'webhook' })]
      const result = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      expect(result).toMatchObject({ ok: false, status: 400 })
      expect(tables.client_approval_links).toHaveLength(0)
    })

    test('treats another organization\'s approval as not found', async () => {
      const result = await createClientApprovalLinkForOrg('org-b', 'apr-1')
      expect(result).toMatchObject({ ok: false, status: 404 })
      expect(tables.client_approval_links).toHaveLength(0)
    })

    test('refuses an approval that is no longer pending or has expired', async () => {
      tables[TABLES.human_approvals] = [approval({ status: 'approved' })]
      expect(await createClientApprovalLinkForOrg(ORG, 'apr-1')).toMatchObject({ ok: false, status: 409 })
      tables[TABLES.human_approvals] = [approval({ expires_at: PAST })]
      expect(await createClientApprovalLinkForOrg(ORG, 'apr-1')).toMatchObject({ ok: false, status: 409 })
    })
  })

  describe('viewing a link', () => {
    test('shows the submitted answers and file names, never file contents or internal ids', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      const response = await GET(requestFor(created.token, ip()), ctxFor(created.token))
      expect(response.status).toBe(200)
      const body = await response.json() as { approval: Record<string, unknown> }
      expect(body.approval.fields).toEqual([
        { label: 'name', value: 'Ada' },
        { label: 'amount', value: '120' },
        { label: 'note', value: 'Urgent' },
        { label: 'secret', value: 'xxxxxxxxxx' },
      ])
      expect(body.approval.files).toEqual(['id.pdf'])
      expect(JSON.stringify(body)).not.toContain('apr-1')
      expect(JSON.stringify(body)).not.toContain('ex-1')
      expect(JSON.stringify(body)).not.toContain(ORG)
      expect(response.headers.get('cache-control')).toContain('no-store')
    })

    test('shows no fields for a run that was not started by a form', () => {
      const view = clientApprovalView({
        approvalId: 'apr-1', orgId: ORG, status: 'pending', expiresAt: FUTURE, message: 'hi', rejectedLoop: null,
        execution: { id: 'ex-1', workflowId: 'wf', projectId: 'p', createdBy: null, triggeredBy: 'webhook', triggerData: { fields: { a: 'b' }, files: [{ name: 'x' }] } },
      })
      expect(view.fields).toEqual([])
      expect(view.files).toEqual([])
    })

    test('an unknown or malformed token gets a 404 with the same wording', async () => {
      const unknown = 'A'.repeat(43)
      const malformed = 'not-a-token'
      for (const token of [unknown, malformed]) {
        const response = await GET(requestFor(token, ip()), ctxFor(token))
        expect(response.status).toBe(404)
        expect((await response.json() as { error: string }).error).toBe('This link is invalid or unavailable')
      }
    })

    test('a link stops showing the answers once the approval is decided', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      tables[TABLES.human_approvals][0].status = 'approved'
      const response = await GET(requestFor(created.token, ip()), ctxFor(created.token))
      expect(response.status).toBe(410)
      const body = await response.json() as { error: string }
      expect(JSON.stringify(body)).not.toContain('Ada')
    })
  })

  describe('deciding', () => {
    const decide = (token: string, body: unknown, address: string) => POST(
      requestFor(token, address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      ctxFor(token),
    )

    test('an approval resolves through the shared resolver with no approver and records one audit row', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      const response = await decide(created.token, { decision: 'approved', note: '  Looks good  ' }, ip())
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ decision: 'approved', resumed: false, auditRecorded: true })
      expect(rpcCalls).toHaveLength(1)
      expect(rpcCalls[0].name).toBe('resolve_human_approval')
      expect(rpcCalls[0].params).toMatchObject({
        p_approval_id: 'apr-1', p_org_id: ORG, p_approver_id: null, p_status: 'approved',
        p_response_data: { client_decision: true, note: 'Looks good' },
      })
      expect(tables.client_approval_decisions).toHaveLength(1)
      expect(tables.client_approval_decisions[0]).toMatchObject({ approval_id: 'apr-1', decision: 'approved', note: 'Looks good' })
    })

    test('the same link cannot decide twice', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      expect((await decide(created.token, { decision: 'rejected' }, ip())).status).toBe(200)
      const again = await decide(created.token, { decision: 'approved' }, ip())
      expect(again.status).toBe(410)
      expect(rpcCalls).toHaveLength(1)
    })

    test('a resolver refusal returns 410 and writes no audit row', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      rpcResult = { error: 'approval_not_pending' }
      const response = await decide(created.token, { decision: 'approved' }, ip())
      expect(response.status).toBe(410)
      expect(tables.client_approval_decisions).toHaveLength(0)
    })

    test('a database failure in the resolver returns 500 and writes no audit row', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      rpcError = new Error('database unavailable')
      const response = await decide(created.token, { decision: 'approved' }, ip())
      expect(response.status).toBe(500)
      expect(tables.client_approval_decisions).toHaveLength(0)
    })

    test('a rejection on a node with a revision loop passes the loop limits to the resolver', async () => {
      tables[TABLES.human_approvals][0].request_data = { rejected_loop: { maxIterations: 3 } }
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      await decide(created.token, { decision: 'rejected', note: 'Amount is wrong' }, ip())
      expect(rpcCalls[0].params).toMatchObject({ p_status: 'rejected', p_max_iterations: 3, p_allow_rejected_loop: true })
    })

    test('rejects an unknown decision and an oversized note before touching the resolver', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      expect((await decide(created.token, { decision: 'maybe' }, ip())).status).toBe(400)
      expect((await decide(created.token, { decision: 'approved', note: 'x'.repeat(2001) }, ip())).status).toBe(400)
      expect(rpcCalls).toHaveLength(0)
    })

    test('a decision that does not resume a run reports resumed as false', async () => {
      const created = await createClientApprovalLinkForOrg(ORG, 'apr-1')
      if (!created.ok) throw new Error('setup failed')
      rpcResult = { should_resume: false, execution: null }
      const response = await decide(created.token, { decision: 'approved' }, ip())
      expect((await response.json() as { resumed: boolean }).resumed).toBe(false)
    })
  })

  describe('audit trail and hashing', () => {
    test('the decisions table is protected by an append-only trigger, with no grants to browsers', () => {
      const sql = readFileSync('supabase/migrations/20261218100000_client_approval_links.sql', 'utf8')
      expect(sql).toContain('before update or delete on public.client_approval_decisions')
      expect(sql).toContain("raise exception 'client_approval_decisions is append-only'")
      expect(sql).toContain('revoke all on table public.client_approval_decisions from anon, authenticated')
      expect(sql).toContain('enable row level security')
    })

    test('request details are stored as keyed hashes, never raw', () => {
      const hash = keyedDetailHash('203.0.113.9')
      expect(hash).toMatch(/^[0-9a-f]{64}$/)
      expect(hash).not.toContain('203.0.113.9')
      expect(keyedDetailHash('203.0.113.9')).toBe(hash)
      expect(keyedDetailHash('')).toBeNull()
      delete process.env.CREDENTIAL_ENCRYPTION_KEY
      expect(keyedDetailHash('203.0.113.9')).toBeNull()
    })
  })
})
