import { claimingLedger } from './external-write-fixture'
import { afterEach, describe, expect, it } from 'bun:test'
import { createHelpScoutExecutor, type HelpScoutDeps } from '@/services/helpscout-node'
import helpscoutConnector from '@/services/connectors/helpscout'
import { executeOperation } from '@/services/connectors/registry'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import { SAFE_AGENT_PROPOSAL_OPERATIONS, SAFE_AGENT_READ_OPERATIONS } from '@/services/agent-tool-broker'
import type { WorkflowDefinition } from '@/lib/types'

type Call = { credentialId: string; operation: string; input: Record<string, unknown>; scope?: Record<string, unknown> }
function fake(result: { data?: unknown; error?: string; code?: string; retryable?: boolean }): { deps: HelpScoutDeps; calls: Call[] } {
  const calls: Call[] = []
  return { calls, deps: { ledger: claimingLedger, run: async (credentialId, operation, input, _s, scope) => { calls.push({ credentialId, operation, input, scope: scope as Record<string, unknown> }); return result as { data: unknown; error?: string; code?: string; retryable?: boolean } } } }
}
const run = (deps: HelpScoutDeps, data: Record<string, unknown>) => createHelpScoutExecutor(deps).execute({ node: { id: 'h', type: 'helpscout_conversation', data }, context: {}, orgId: 'org1', projectId: 'p1', executionId: 'run-test', nodeExecutionId: 'node-run-test' })
const base = { credentialId: 'c1', conversationId: '555' }

describe('helpscout step', () => {
  it('reads a conversation with the credential scope', async () => {
    const { deps, calls } = fake({ data: { id: 555, subject: 'Hi' } })
    const out = await run(deps, base)
    expect(out.output).toMatchObject({ id: 555 })
    expect(calls[0]).toMatchObject({ credentialId: 'c1', operation: 'get_conversation', input: { conversation_id: 555 }, scope: { projectId: 'p1', orgId: 'org1', integrationId: 'helpscout', requireValid: true } })
  })
  it('a private note is not public, a reply is, an update carries no comment', async () => {
    const note = fake({ data: {} }); await run(note.deps, { ...base, operation: 'internal_note', body: ' draft ' })
    expect(note.calls[0]).toMatchObject({ operation: 'update_conversation', input: { comment: 'draft', public: false } })
    const reply = fake({ data: {} }); await run(reply.deps, { ...base, operation: 'reply', body: 'Hello' })
    expect(reply.calls[0].input).toMatchObject({ comment: 'Hello', public: true })
    const upd = fake({ data: {} }); await run(upd.deps, { ...base, operation: 'update_conversation', status: 'closed', tags: 'a, b', body: 'ignored' })
    expect(upd.calls[0].input).toMatchObject({ comment: '', public: false, status: 'closed', add_tags: ['a', 'b'] })
  })
  it('refuses missing or odd settings before calling Help Scout', async () => {
    const { deps, calls } = fake({ data: {} })
    for (const data of [{ ...base, credentialId: '' }, { ...base, conversationId: 'abc' }, { ...base, operation: 'delete' }, { ...base, operation: 'reply', body: ' ' }, { ...base, operation: 'update_conversation' }]) {
      expect((await run(deps, data)).error).toBeTruthy()
    }
    expect(calls).toHaveLength(0)
  })
  it('a failed write is never retryable, a failed read keeps what the provider said', async () => {
    expect((await run(fake({ error: 'x', retryable: true }).deps, { ...base, operation: 'reply', body: 'x' })).error?.retryable).toBe(false)
    expect((await run(fake({ error: 'x', retryable: true }).deps, base)).error?.retryable).toBe(true)
  })
})

describe('helpscout connector', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  const ctx = { auth: { type: 'basic_auth', username: 'APPID', password: 'SECRET' } } as never
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const empty = (status: number) => new Response(null, { status })
  const conv = { id: 555, subject: 'Hi', status: 'active', primaryCustomer: { id: 9, email: 'c@x.com' }, tags: [{ id: 1, tag: 'old' }], _embedded: { threads: [
    { type: 'message', body: '<p>Agent reply</p>', createdAt: 't2' }, { type: 'customer', body: '<p>Hello &amp; help</p><br>Thanks', createdAt: 't1' },
  ] } }
  type Seen = Array<{ url: string; method?: string; body?: unknown; auth?: string }>
  const stub = (responder: (url: string, init?: RequestInit) => Response) => {
    const seen: Seen = []
    globalThis.fetch = (async (u: string | URL, init?: RequestInit) => {
      seen.push({ url: String(u), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: (init?.headers as Record<string, string> | undefined)?.Authorization })
      return responder(String(u), init)
    }) as typeof fetch
    return seen
  }
  const token = (url: string) => url.endsWith('/oauth2/token') ? json({ access_token: 'TOK', expires_in: 172800 }) : null
  const getOp = helpscoutConnector.operations.get_conversation.execute
  const update = helpscoutConnector.operations.update_conversation.execute

  it('swaps the app id and secret for a token, then reads the conversation as plain text', async () => {
    const seen = stub(url => token(url) ?? json(conv))
    const out = await getOp(ctx, { conversation_id: 555 })
    expect(seen[0]).toMatchObject({ url: 'https://api.helpscout.net/v2/oauth2/token', method: 'POST', body: { grant_type: 'client_credentials', client_id: 'APPID', client_secret: 'SECRET' } })
    expect(seen[1]).toMatchObject({ url: 'https://api.helpscout.net/v2/conversations/555?embed=threads', auth: 'Bearer TOK' })
    expect(out.data).toMatchObject({ id: 555, status: 'active', tags: ['old'], customerEmail: 'c@x.com', url: 'https://secure.helpscout.net/conversation/555' })
    expect(String((out.data as Record<string, unknown>).description)).toBe('Hello & help\nThanks')
  })
  it('a wrong app id or secret gives a plain sign-in message and no conversation call', async () => {
    const seen = stub(() => json({ error: 'invalid_client' }, 401))
    const out = await getOp(ctx, { conversation_id: 555 })
    expect(out.error).toContain('sign-in failed')
    expect(out.status).toBe(401)
    expect(out.retryable).toBeFalsy()
    expect(seen).toHaveLength(1)
  })
  it('a private note goes to notes, a public reply names the customer from the conversation', async () => {
    const seen = stub((url, init) => token(url) ?? (init?.method === 'GET' ? json(conv) : empty(201)))
    await update(ctx, { conversation_id: 555, comment: 'Note', public: false })
    await update(ctx, { conversation_id: 555, comment: 'Hello', public: true })
    const posts = seen.filter(s => s.method === 'POST' && !s.url.endsWith('/token'))
    expect(posts[0]).toMatchObject({ url: 'https://api.helpscout.net/v2/conversations/555/notes', body: { text: 'Note' } })
    expect(posts[1]).toMatchObject({ url: 'https://api.helpscout.net/v2/conversations/555/reply', body: { customer: { id: 9 }, text: 'Hello', draft: false } })
  })
  it('changes status with a patch and merges tags into the current ones', async () => {
    const seen = stub((url, init) => token(url) ?? (init?.method === 'GET' ? json(conv) : empty(204)))
    const out = await update(ctx, { conversation_id: 555, status: 'closed', add_tags: ['new', 'old'] })
    const patch = seen.find(s => s.method === 'PATCH')!
    expect(patch.body).toEqual([{ op: 'replace', path: '/status', value: 'closed' }])
    expect(seen.find(s => s.method === 'PUT')!.body).toEqual({ tags: ['old', 'new'] })
    expect(out.data).toMatchObject({ id: 555, commentAdded: false })
  })
  it('says what already happened when a later step fails, and is not retryable', async () => {
    stub((url, init) => token(url) ?? (init?.method === 'GET' ? json(conv) : init?.method === 'PATCH' ? json({ message: 'Bad status' }, 400) : empty(201)))
    const out = await update(ctx, { conversation_id: 555, comment: 'x', public: false, status: 'closed' })
    expect(out.error).toContain('The note was added, but the status could not be changed')
    expect(out.retryable).toBe(false)
  })
  it('turns API errors into plain messages, transports the status, and the registry marks rate limits retryable', async () => {
    stub(url => token(url) ?? json({ message: 'Not found' }, 404))
    const notFound = await getOp(ctx, { conversation_id: 555 })
    expect(notFound.error).toBe('Help Scout: Not found')
    expect(notFound.status).toBe(404)
    stub(url => token(url) ?? json({}, 429))
    const limited = await executeOperation('helpscout', 'get_conversation', ctx, { conversation_id: 555 })
    expect(limited.retryable).toBe(true)
    expect(limited.code).toBe('PROVIDER_RATE_LIMITED')
  })
  it('never calls Help Scout for a bad id, status, tag, empty update or missing sign-in details', async () => {
    const seen = stub(() => json({}))
    for (const bad of [{ conversation_id: 0 }, { conversation_id: '5/../6' }, { conversation_id: 'x' }]) {
      expect((await getOp(ctx, bad)).error).toBeTruthy()
      expect((await update(ctx, { ...bad, comment: 'x' })).error).toBeTruthy()
    }
    const ok = { conversation_id: 5 }
    for (const bad of [{ ...ok, status: 'spam' }, { ...ok, add_tags: ['bad tag'] }, { ...ok, add_tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { ...ok }]) expect((await update(ctx, bad)).error).toBeTruthy()
    expect((await getOp({ auth: { type: 'basic_auth' } } as never, ok)).error).toContain('app ID and app secret')
    expect(seen).toHaveLength(0)
  })
  it('a reply is refused when the conversation shows no customer', async () => {
    const seen = stub((url, init) => token(url) ?? (init?.method === 'GET' ? json({ id: 555, tags: [] }) : empty(201)))
    const out = await update(ctx, { conversation_id: 555, comment: 'Hi', public: true })
    expect(out.error).toContain('customer')
    expect(seen.some(s => s.url.endsWith('/reply'))).toBe(false)
  })
  it('agents are not given Help Scout operations', () => {
    expect(SAFE_AGENT_READ_OPERATIONS.helpscout).toBeUndefined()
    expect(SAFE_AGENT_PROPOSAL_OPERATIONS.helpscout).toBeUndefined()
  })
})

const wf = (data: Record<string, unknown>, withApproval = false): WorkflowDefinition => ({
  nodes: [
    { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    ...(withApproval ? [{ id: 'ap', type: 'human_approval', position: { x: 1, y: 0 }, data: { approvers: ['a'] } }] : []),
    { id: 'h', type: 'helpscout_conversation', position: { x: 2, y: 0 }, data },
  ],
  edges: withApproval ? [{ id: 'e1', source: 't', target: 'ap' }, { id: 'e2', source: 'ap', target: 'h', sourceHandle: 'approved' }] : [{ id: 'e1', source: 't', target: 'h' }],
  variables: [],
}) as WorkflowDefinition

describe('helpscout step wiring', () => {
  it('is registered as a real executor', () => {
    expect(listNodeExecutors().map(e => e.type)).toContain('helpscout_conversation')
    expect(get('helpscout_conversation')).toBeDefined()
    expect(getNodeRuntimeSupport('helpscout_conversation')).toBe('executor')
  })
  it('validation asks for a connection, conversation and text', () => {
    expect(validateWorkflowDAG(wf({ ...base })).errors).toEqual([])
    const text = validateWorkflowDAG(wf({ operation: 'reply' })).errors.join(' ')
    for (const part of ['Help Scout connection', 'conversation number', 'reply text']) expect(text).toContain(part)
  })
  it('a finished write blocks automatic retry, a read does not', () => {
    const done = (operation: string) => [{ status: 'success', node_type: 'helpscout_conversation', input: { operation } }] as never
    expect(findUnsafeWorkflowRetryNode(done('reply'))).toBeDefined()
    expect(findUnsafeWorkflowRetryNode(done('read_conversation'))).toBeUndefined()
  })
  it('the doctor asks for an approval before a write, not before a read', () => {
    const ids = (d: WorkflowDefinition) => runDoctorChecks(d).map(f => f.id)
    expect(ids(wf({ ...base, operation: 'reply', body: 'x' }))).toContain('missing-approval-h')
    expect(ids(wf({ ...base, operation: 'read_conversation' }))).not.toContain('missing-approval-h')
    expect(ids(wf({ ...base, operation: 'reply', body: 'x' }, true))).not.toContain('missing-approval-h')
  })
})
