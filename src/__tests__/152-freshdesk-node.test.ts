import { claimingLedger } from './external-write-fixture'
import { afterEach, describe, expect, it } from 'bun:test'
import { createFreshdeskExecutor, type FreshdeskDeps } from '@/services/freshdesk-node'
import { parseFreshdeskDomain } from '@/lib/zendesk-subdomain'
import freshdeskConnector from '@/services/connectors/freshdesk'
import { executeOperation } from '@/services/connectors/registry'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import { SAFE_AGENT_PROPOSAL_OPERATIONS, SAFE_AGENT_READ_OPERATIONS } from '@/services/agent-tool-broker'
import type { WorkflowDefinition } from '@/lib/types'

describe('domain parser', () => {
  it('reads a Freshdesk domain from plain, host and link forms, and rejects anything else', () => {
    expect(parseFreshdeskDomain('acme')).toBe('acme')
    expect(parseFreshdeskDomain(' Acme.Freshdesk.com ')).toBe('acme')
    expect(parseFreshdeskDomain('https://acme.freshdesk.com/a/tickets/1')).toBe('acme')
    for (const bad of ['', 'evil.com', 'acme.evil.com', 'acme.zendesk.com', 'http://acme.freshdesk.com', 'acme.freshdesk.com.evil.io', 5, null]) {
      expect(parseFreshdeskDomain(bad as unknown)).toBeNull()
    }
  })
})

type Call = { credentialId: string; operation: string; input: Record<string, unknown>; scope?: Record<string, unknown> }
function fake(result: { data?: unknown; error?: string; code?: string; retryable?: boolean }): { deps: FreshdeskDeps; calls: Call[] } {
  const calls: Call[] = []
  return { calls, deps: { ledger: claimingLedger, run: async (credentialId, operation, input, _s, scope) => { calls.push({ credentialId, operation, input, scope: scope as Record<string, unknown> }); return result as { data: unknown; error?: string; code?: string; retryable?: boolean } } } }
}
const run = (deps: FreshdeskDeps, data: Record<string, unknown>) => createFreshdeskExecutor(deps).execute({ node: { id: 'f', type: 'freshdesk_ticket', data }, context: {}, orgId: 'org1', projectId: 'p1', executionId: 'run-test', nodeExecutionId: 'node-run-test' })
const base = { credentialId: 'c1', domain: 'acme', ticketId: '1234' }

describe('freshdesk step', () => {
  it('reads a ticket with the credential scope', async () => {
    const { deps, calls } = fake({ data: { id: 1234, subject: 'Hi', status: 'open' } })
    const out = await run(deps, base)
    expect(out.output).toMatchObject({ id: 1234, subject: 'Hi' })
    expect(calls[0]).toMatchObject({ credentialId: 'c1', operation: 'get_ticket', input: { domain: 'acme', ticket_id: 1234 }, scope: { projectId: 'p1', orgId: 'org1', integrationId: 'freshdesk', requireValid: true } })
  })
  it('a private note is not public, a reply is', async () => {
    const note = fake({ data: {} }); await run(note.deps, { ...base, operation: 'internal_note', body: ' draft ' })
    expect(note.calls[0]).toMatchObject({ operation: 'update_ticket', input: { comment: 'draft', public: false } })
    const reply = fake({ data: {} }); await run(reply.deps, { ...base, operation: 'reply', body: 'Hello' })
    expect(reply.calls[0].input).toMatchObject({ comment: 'Hello', public: true })
  })
  it('refuses missing or odd settings before calling Freshdesk', async () => {
    const { deps, calls } = fake({ data: {} })
    for (const data of [
      { ...base, credentialId: '' }, { ...base, domain: '' }, { ...base, domain: 'evil.com' }, { ...base, ticketId: 'abc' }, { ...base, operation: 'delete' },
      { ...base, operation: 'reply', body: '  ' }, { ...base, operation: 'update_ticket' },
    ]) expect((await run(deps, data)).error).toBeTruthy()
    expect(calls).toHaveLength(0)
  })
  it('a failed write is never retryable, a failed read keeps what the provider said', async () => {
    expect((await run(fake({ error: 'Freshdesk: boom', retryable: true }).deps, { ...base, operation: 'reply', body: 'x' })).error?.retryable).toBe(false)
    expect((await run(fake({ error: 'Freshdesk: slow', retryable: true }).deps, base)).error?.retryable).toBe(true)
  })
})

describe('freshdesk connector', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  const ctx = { auth: { type: 'api_key', apiKey: 'KEY123' } } as never
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const stub = (responder: (url: string, init?: RequestInit) => Response) => { const seen: Array<{ url: string; init?: RequestInit }> = []; globalThis.fetch = (async (u: string | URL, init?: RequestInit) => { seen.push({ url: String(u), init }); return responder(String(u), init) }) as typeof fetch; return seen }
  const getOp = freshdeskConnector.operations.get_ticket.execute
  const update = freshdeskConnector.operations.update_ticket.execute

  it('reads a ticket with the key as basic auth and maps numbers to words', async () => {
    const seen = stub(() => json({ id: 7, subject: 'Hi', description_text: 'x'.repeat(20_000), status: 3, priority: 4, tags: ['a'], requester_id: 9 }))
    const out = await getOp(ctx, { domain: 'Acme', ticket_id: 7 })
    expect(seen[0].url).toBe('https://acme.freshdesk.com/api/v2/tickets/7')
    expect((seen[0].init?.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('KEY123:X').toString('base64')}`)
    expect(out.data).toMatchObject({ id: 7, status: 'pending', priority: 'urgent', tags: ['a'], url: 'https://acme.freshdesk.com/a/tickets/7' })
    expect(String((out.data as Record<string, unknown>).description).length).toBe(10_000)
  })
  it('a private note goes to notes with private true, a public reply to reply', async () => {
    const seen = stub(() => json({ id: 1 }, 201))
    await update(ctx, { domain: 'acme', ticket_id: 7, comment: 'Hello', public: false })
    await update(ctx, { domain: 'acme', ticket_id: 7, comment: 'Hello', public: true })
    expect(seen[0].url).toBe('https://acme.freshdesk.com/api/v2/tickets/7/notes')
    expect(JSON.parse(String(seen[0].init?.body))).toEqual({ body: 'Hello', private: true })
    expect(seen[1].url).toBe('https://acme.freshdesk.com/api/v2/tickets/7/reply')
    expect(JSON.parse(String(seen[1].init?.body))).toEqual({ body: 'Hello' })
  })
  it('merges new tags into the current ones and sends status and priority as numbers', async () => {
    const seen = stub((url, init) => (init?.method === 'GET' ? json({ id: 7, tags: ['old'] }) : json({ id: 7, status: 4, priority: 3, tags: ['old', 'new'] })))
    const out = await update(ctx, { domain: 'acme', ticket_id: 7, status: 'resolved', priority: 'high', add_tags: ['new', 'old'] })
    expect(seen.map(s => s.init?.method)).toEqual(['GET', 'PUT'])
    expect(JSON.parse(String(seen[1].init?.body))).toEqual({ status: 4, priority: 3, tags: ['old', 'new'] })
    expect(out.data).toMatchObject({ status: 'resolved', priority: 'high', commentAdded: false })
  })
  it('says the comment was added when the later update fails, and never marks it retryable', async () => {
    stub((url, init) => (init?.method === 'PUT' ? json({ description: 'Validation failed' }, 400) : json({ id: 1 }, 201)))
    const out = await update(ctx, { domain: 'acme', ticket_id: 7, comment: 'x', status: 'open' })
    expect(out.error).toContain('The comment was added')
    expect(out.retryable).toBe(false)
  })
  it('turns errors into plain messages, transports the status, and the registry marks rate limits retryable', async () => {
    stub(() => json({ description: 'Resource not found' }, 404))
    const notFound = await getOp(ctx, { domain: 'acme', ticket_id: 7 })
    expect(notFound.error).toBe('Freshdesk: Resource not found')
    expect(notFound.status).toBe(404)
    stub(() => json({}, 429))
    const limited = await executeOperation('freshdesk', 'get_ticket', ctx, { domain: 'acme', ticket_id: 7 })
    expect(limited.retryable).toBe(true)
    expect(limited.code).toBe('PROVIDER_RATE_LIMITED')
  })
  it('never calls Freshdesk for a bad host, ticket, status, priority, tag or an empty update', async () => {
    const seen = stub(() => json({}))
    for (const bad of [{ domain: 'evil.com/x', ticket_id: 7 }, { domain: 'acme', ticket_id: '7/../8' }, { domain: 'acme', ticket_id: 0 }, { domain: 'acme@evil', ticket_id: 7 }]) {
      expect((await getOp(ctx, bad)).error).toBeTruthy()
      expect((await update(ctx, { ...bad, comment: 'x' })).error).toBeTruthy()
    }
    const ok = { domain: 'acme', ticket_id: 7 }
    for (const bad of [{ ...ok, status: 'solved' }, { ...ok, priority: 'normal' }, { ...ok, add_tags: ['bad tag'] }, { ...ok }]) expect((await update(ctx, bad)).error).toBeTruthy()
    expect((await getOp({ auth: { type: 'api_key' } } as never, ok)).error).toContain('API key')
    expect(seen).toHaveLength(0)
  })
  it('agents are not given Freshdesk operations', () => {
    expect(SAFE_AGENT_READ_OPERATIONS.freshdesk).toBeUndefined()
    expect(SAFE_AGENT_PROPOSAL_OPERATIONS.freshdesk).toBeUndefined()
  })
})

const wf = (data: Record<string, unknown>, withApproval = false): WorkflowDefinition => ({
  nodes: [
    { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    ...(withApproval ? [{ id: 'ap', type: 'human_approval', position: { x: 1, y: 0 }, data: { approvers: ['a'] } }] : []),
    { id: 'f', type: 'freshdesk_ticket', position: { x: 2, y: 0 }, data },
  ],
  edges: withApproval ? [{ id: 'e1', source: 't', target: 'ap' }, { id: 'e2', source: 'ap', target: 'f', sourceHandle: 'approved' }] : [{ id: 'e1', source: 't', target: 'f' }],
  variables: [],
}) as WorkflowDefinition

describe('freshdesk step wiring', () => {
  it('is registered as a real executor', () => {
    expect(listNodeExecutors().map(e => e.type)).toContain('freshdesk_ticket')
    expect(get('freshdesk_ticket')).toBeDefined()
    expect(getNodeRuntimeSupport('freshdesk_ticket')).toBe('executor')
  })
  it('validation asks for a connection, domain, ticket and text', () => {
    expect(validateWorkflowDAG(wf({ ...base })).errors).toEqual([])
    const text = validateWorkflowDAG(wf({ operation: 'reply' })).errors.join(' ')
    for (const part of ['Freshdesk connection', 'domain', 'ticket number', 'reply text']) expect(text).toContain(part)
  })
  it('a finished write blocks automatic retry, a read does not', () => {
    const done = (operation: string) => [{ status: 'success', node_type: 'freshdesk_ticket', input: { operation } }] as never
    expect(findUnsafeWorkflowRetryNode(done('internal_note'))).toBeDefined()
    expect(findUnsafeWorkflowRetryNode(done('read_ticket'))).toBeUndefined()
  })
  it('the doctor asks for an approval before a write, not before a read', () => {
    const ids = (d: WorkflowDefinition) => runDoctorChecks(d).map(f => f.id)
    expect(ids(wf({ ...base, operation: 'reply', body: 'x' }))).toContain('missing-approval-f')
    expect(ids(wf({ ...base, operation: 'read_ticket' }))).not.toContain('missing-approval-f')
    expect(ids(wf({ ...base, operation: 'reply', body: 'x' }, true))).not.toContain('missing-approval-f')
  })
})
