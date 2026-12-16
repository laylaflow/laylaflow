import { claimingLedger } from './external-write-fixture'
import { afterEach, describe, expect, it } from 'bun:test'
import { createZendeskExecutor, parseSubdomain, parseTags, readTicketNumber, type ZendeskDeps } from '@/services/zendesk-node'
import zendeskConnector from '@/services/connectors/zendesk'
import { executeOperation } from '@/services/connectors/registry'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import { SAFE_AGENT_PROPOSAL_OPERATIONS, SAFE_AGENT_READ_OPERATIONS } from '@/services/agent-tool-broker'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { templateSetup } from '@/lib/template-insert'
import { setupPatches, setupProblems } from '@/lib/template-setup-apply'
import type { WorkflowDefinition } from '@/lib/types'

describe('parsers', () => {
  it('reads a subdomain from plain, host and link forms, and rejects anything else', () => {
    expect(parseSubdomain('acme')).toBe('acme')
    expect(parseSubdomain(' Acme.Zendesk.com ')).toBe('acme')
    expect(parseSubdomain('https://acme.zendesk.com/agent/tickets/1')).toBe('acme')
    for (const bad of ['', 'a b', 'acme/x', 'evil.com', 'acme.evil.com', 'http://acme.zendesk.com', 'ftp://acme', '-acme', 'acme-', 'a'.repeat(64), 'acme.zendesk.com.evil.io', 5, null, undefined]) {
      expect(parseSubdomain(bad as unknown)).toBeNull()
    }
  })
  it('reads ticket numbers and tags', () => {
    expect(readTicketNumber(1234)).toBe(1234)
    expect(readTicketNumber(' #1234 ')).toBe(1234)
    for (const bad of [0, -1, 1.5, 'x', '', '1 2', null, undefined]) expect(readTicketNumber(bad as unknown)).toBeNull()
    expect(parseTags('a, b;c\nd')).toEqual(['a', 'b', 'c', 'd'])
    expect(parseTags(['x', ' ', 'y'])).toEqual(['x', 'y'])
    expect(parseTags(undefined)).toEqual([])
  })
})

type Call = { credentialId: string; operation: string; input: Record<string, unknown>; scope?: Record<string, unknown> }
function fake(result: { data?: unknown; error?: string; code?: string; retryable?: boolean }): { deps: ZendeskDeps; calls: Call[] } {
  const calls: Call[] = []
  return { calls, deps: { ledger: claimingLedger, run: async (credentialId, operation, input, _s, scope) => { calls.push({ credentialId, operation, input, scope: scope as Record<string, unknown> }); return result as { data: unknown; error?: string; code?: string; retryable?: boolean } } } }
}
const run = (deps: ZendeskDeps, data: Record<string, unknown>) => createZendeskExecutor(deps).execute({ node: { id: 'z', type: 'zendesk_ticket', data }, context: {}, orgId: 'org1', projectId: 'p1', executionId: 'run-test', nodeExecutionId: 'node-run-test' })
const base = { credentialId: 'c1', subdomain: 'acme', ticketId: '1234' }

describe('zendesk step', () => {
  it('reads a ticket with the credential scope', async () => {
    const { deps, calls } = fake({ data: { id: 1234, subject: 'Hi', status: 'open' } })
    const out = await run(deps, base)
    expect(out.output).toMatchObject({ id: 1234, subject: 'Hi', status: 'open' })
    expect(calls[0]).toMatchObject({ credentialId: 'c1', operation: 'get_ticket', input: { subdomain: 'acme', ticket_id: 1234 }, scope: { projectId: 'p1', orgId: 'org1', integrationId: 'zendesk', requireValid: true } })
  })
  it('an internal note is not public, a reply is', async () => {
    const note = fake({ data: {} }); await run(note.deps, { ...base, operation: 'internal_note', body: ' draft ' })
    expect(note.calls[0]).toMatchObject({ operation: 'update_ticket', input: { comment: 'draft', public: false } })
    const reply = fake({ data: {} }); await run(reply.deps, { ...base, operation: 'reply', body: 'Hello' })
    expect(reply.calls[0].input).toMatchObject({ comment: 'Hello', public: true })
  })
  it('an update sends status, priority and tags and no comment', async () => {
    const { deps, calls } = fake({ data: {} })
    await run(deps, { ...base, operation: 'update_ticket', status: 'pending', priority: 'high', tags: 'a, b', body: 'ignored' })
    expect(calls[0].input).toMatchObject({ comment: '', public: false, status: 'pending', priority: 'high', add_tags: ['a', 'b'] })
  })
  it('refuses missing or odd settings before calling Zendesk', async () => {
    const { deps, calls } = fake({ data: {} })
    for (const data of [
      { ...base, credentialId: '' }, { ...base, subdomain: '' }, { ...base, subdomain: 'evil.com' }, { ...base, ticketId: 'abc' }, { ...base, operation: 'delete' },
      { ...base, operation: 'reply', body: '  ' }, { ...base, operation: 'internal_note' }, { ...base, operation: 'update_ticket' },
    ]) expect((await run(deps, data)).error).toBeTruthy()
    expect(calls).toHaveLength(0)
  })
  it('a failed write is never marked retryable, a failed read keeps what the provider said', async () => {
    expect((await run(fake({ error: 'Zendesk: boom', retryable: true }).deps, { ...base, operation: 'reply', body: 'x' })).error?.retryable).toBe(false)
    expect((await run(fake({ error: 'Zendesk: slow down', retryable: true }).deps, base)).error?.retryable).toBe(true)
  })
})

describe('zendesk connector', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  const auth = { type: 'basic_auth', username: 'agent@acme.com', password: 'tok' }
  const ctx = { auth } as never
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const stub = (responder: (url: string, init?: RequestInit) => Response) => { const seen: Array<{ url: string; init?: RequestInit }> = []; globalThis.fetch = (async (u: string | URL, init?: RequestInit) => { seen.push({ url: String(u), init }); return responder(String(u), init) }) as typeof fetch; return seen }
  const get = zendeskConnector.operations.get_ticket.execute
  const update = zendeskConnector.operations.update_ticket.execute

  it('reads a ticket with basic auth email/token and returns a trimmed ticket with an agent link', async () => {
    const seen = stub(() => json({ ticket: { id: 7, subject: 'Hi', description: 'x'.repeat(20_000), status: 'open', priority: null, tags: ['a'], requester_id: 9, created_at: 'c', updated_at: 'u' } }))
    const out = await get(ctx, { subdomain: 'Acme', ticket_id: 7 })
    expect(seen[0].url).toBe('https://acme.zendesk.com/api/v2/tickets/7.json')
    expect((seen[0].init?.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('agent@acme.com/token:tok').toString('base64')}`)
    const data = out.data as Record<string, unknown>
    expect(String(data.description).length).toBe(10_000)
    expect(data).toMatchObject({ id: 7, status: 'open', tags: ['a'], requesterId: 9, url: 'https://acme.zendesk.com/agent/tickets/7' })
  })
  it('accepts a username that already ends in /token and the api key "email:token" form', async () => {
    const seen = stub(() => json({ ticket: { id: 7 } }))
    await get({ auth: { type: 'basic_auth', username: 'agent@acme.com/token', password: 't' } } as never, { subdomain: 'acme', ticket_id: 7 })
    await get({ auth: { type: 'api_key', apiKey: 'agent@acme.com:t2' } } as never, { subdomain: 'acme', ticket_id: 7 })
    const decode = (i: number) => Buffer.from(String((seen[i].init?.headers as Record<string, string>).Authorization).slice(6), 'base64').toString()
    expect(decode(0)).toBe('agent@acme.com/token:t')
    expect(decode(1)).toBe('agent@acme.com/token:t2')
  })
  it('sends a comment, status, priority and additional tags in one update', async () => {
    const seen = stub(() => json({ ticket: { id: 7, status: 'pending', tags: ['a', 'new'] } }))
    const out = await update(ctx, { subdomain: 'acme', ticket_id: 7, comment: 'Looking into it', public: false, status: 'pending', priority: 'high', add_tags: ['new'] })
    expect(seen[0].init?.method).toBe('PUT')
    expect(JSON.parse(String(seen[0].init?.body))).toEqual({ ticket: { comment: { body: 'Looking into it', public: false }, status: 'pending', priority: 'high', additional_tags: ['new'] } })
    expect(out.data).toMatchObject({ commentAdded: true, commentPublic: false, status: 'pending' })
  })
  it('turns Zendesk errors into plain messages, transports the status, and the registry marks rate limits retryable', async () => {
    stub(() => json({ error: 'RecordNotFound', description: 'Not found' }, 404))
    const notFound = await get(ctx, { subdomain: 'acme', ticket_id: 7 })
    expect(notFound.error).toBe('Zendesk: RecordNotFound')
    expect(notFound.status).toBe(404)
    stub(() => json({ error: 'Too many requests' }, 429))
    const limited = await executeOperation('zendesk', 'get_ticket', ctx, { subdomain: 'acme', ticket_id: 7 })
    expect(limited.retryable).toBe(true)
    expect(limited.code).toBe('PROVIDER_RATE_LIMITED')
  })
  it('never calls Zendesk for a bad host, ticket, status, priority, tag or an empty update', async () => {
    const seen = stub(() => json({}))
    for (const bad of [{ subdomain: 'evil.com/x', ticket_id: 7 }, { subdomain: 'acme', ticket_id: '7/../8' }, { subdomain: 'acme', ticket_id: 0 }, { subdomain: 'acme@evil', ticket_id: 7 }]) {
      expect((await get(ctx, bad)).error).toBeTruthy()
      expect((await update(ctx, { ...bad, comment: 'x' })).error).toBeTruthy()
    }
    const ok = { subdomain: 'acme', ticket_id: 7 }
    for (const bad of [{ ...ok, status: 'closed' }, { ...ok, status: 'whatever' }, { ...ok, priority: 'critical' }, { ...ok, add_tags: ['bad tag'] }, { ...ok, add_tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { ...ok }]) {
      expect((await update(ctx, bad)).error).toBeTruthy()
    }
    expect((await get({ auth: { type: 'basic_auth' } } as never, ok)).error).toContain('email and API token')
    expect(seen).toHaveLength(0)
  })
  it('agents are not given Zendesk operations', () => {
    expect(SAFE_AGENT_READ_OPERATIONS.zendesk).toBeUndefined()
    expect(SAFE_AGENT_PROPOSAL_OPERATIONS.zendesk).toBeUndefined()
  })
})

const wf = (data: Record<string, unknown>, withApproval = false): WorkflowDefinition => ({
  nodes: [
    { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    ...(withApproval ? [{ id: 'ap', type: 'human_approval', position: { x: 1, y: 0 }, data: { approvers: ['a'] } }] : []),
    { id: 'z', type: 'zendesk_ticket', position: { x: 2, y: 0 }, data },
  ],
  edges: withApproval ? [{ id: 'e1', source: 't', target: 'ap' }, { id: 'e2', source: 'ap', target: 'z', sourceHandle: 'approved' }] : [{ id: 'e1', source: 't', target: 'z' }],
  variables: [],
}) as WorkflowDefinition

describe('zendesk step wiring', () => {
  it('is registered as a real executor', () => {
    expect(listNodeExecutors().map(e => e.type)).toContain('zendesk_ticket')
    expect(get('zendesk_ticket')).toBeDefined()
    expect(getNodeRuntimeSupport('zendesk_ticket')).toBe('executor')
  })
  it('validation asks for a connection, subdomain, ticket and text', () => {
    expect(validateWorkflowDAG(wf({ ...base })).errors).toEqual([])
    const text = validateWorkflowDAG(wf({ operation: 'reply' })).errors.join(' ')
    for (const part of ['Zendesk connection', 'subdomain', 'ticket number', 'reply text']) expect(text).toContain(part)
    expect(validateWorkflowDAG(wf({ ...base, operation: 'delete' })).errors.join(' ')).toContain('must read, reply')
  })
  it('a finished write blocks automatic retry, a read does not', () => {
    const done = (operation: string) => [{ status: 'success', node_type: 'zendesk_ticket', input: { operation } }] as never
    expect(findUnsafeWorkflowRetryNode(done('internal_note'))).toBeDefined()
    expect(findUnsafeWorkflowRetryNode(done('update_ticket'))).toBeDefined()
    expect(findUnsafeWorkflowRetryNode(done('read_ticket'))).toBeUndefined()
  })
  it('the doctor asks for an approval before a write, not before a read', () => {
    const ids = (d: WorkflowDefinition) => runDoctorChecks(d).map(f => f.id)
    expect(ids(wf({ ...base, operation: 'reply', body: 'x' }))).toContain('missing-approval-z')
    expect(ids(wf({ ...base, operation: 'read_ticket' }))).not.toContain('missing-approval-z')
    expect(ids(wf({ ...base, operation: 'reply', body: 'x' }, true))).not.toContain('missing-approval-z')
  })
  it('Finish setup fills the connection and a cleaned subdomain, never overwriting, and flags a bad one', () => {
    const def = wf({ operation: 'internal_note', body: 'x', ticketId: '1' })
    expect(setupPatches(def, { zendeskCredentialId: 'zd1', zendeskSubdomain: 'https://Acme.zendesk.com/agent' })).toEqual([{ nodeId: 'z', patch: { credentialId: 'zd1', subdomain: 'acme' } }])
    const set = wf({ operation: 'internal_note', body: 'x', ticketId: '1', credentialId: 'mine', subdomain: 'mine' })
    expect(setupPatches(set, { zendeskCredentialId: 'zd1', zendeskSubdomain: 'acme' })).toEqual([])
    expect(setupProblems({ zendeskSubdomain: 'evil.com' }).join(' ')).toContain('Zendesk subdomain')
  })
})

describe('Smart ticket triage template adds notes to the Zendesk ticket after approval', () => {
  const t = WORKFLOW_TEMPLATES.find(x => x.id === 'smart-ticket-triage-escalation')!
  const notes = t.definition.nodes.filter(n => n.type === 'zendesk_ticket')
  it('has three internal-note steps, none of them a public reply', () => {
    expect(notes.map(n => n.id).sort()).toEqual(['note-docs', 'note-esc', 'note-std'])
    for (const n of notes) {
      expect(n.data).toMatchObject({ operation: 'internal_note', credentialId: '', subdomain: '', ticketId: '{{ webhook.trigger.ticket_id }}' })
      expect(n.data.operation).not.toBe('reply')
    }
    expect(notes.find(n => n.id === 'note-esc')!.data.priority).toBe('high')
  })
  it('each note comes straight after its approval and the sample input has a ticket id', () => {
    const sources = (id: string) => t.definition.edges.filter(e => e.target === id).map(e => e.source)
    expect(sources('note-docs')).toEqual(['approve-docs'])
    expect(sources('note-std')).toEqual(['approve-std'])
    expect(sources('note-esc')).toEqual(['escalate-approval'])
    expect(t.sampleInput).toMatchObject({ ticket_id: 1234 })
    expect(templateSetup(t.definition).find(i => i.kind === 'zendesk')?.nodeIds.sort()).toEqual(['note-docs', 'note-esc', 'note-std'])
  })
})

describe('browser bundle safety', () => {
  it('the setup code used by the dialog does not import server-only step code', async () => {
    for (const file of ['src/lib/template-setup-apply.ts', 'src/lib/template-insert.ts', 'src/lib/zendesk-subdomain.ts']) {
      const src = await Bun.file(file).text()
      expect(src).not.toMatch(/from '@\/services\/(zendesk|github|calendar|spreadsheet)-node'/)
      expect(src).not.toContain('integration-manager')
    }
  })
})
