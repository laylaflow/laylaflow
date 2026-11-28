import { afterEach, describe, expect, it } from 'bun:test'
import zendesk from '@/services/connectors/zendesk'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseZendeskTickets } from '@/services/event-triggers/providers/zendesk'
import { classifyConnectorOperation } from '@/services/workflow-side-effects'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (auth: Record<string, unknown> = { username: 'agent@acme.com', password: 'tok_secret' }): ConnectorContext =>
  ({ auth: { type: 'basic_auth', ...auth } as ConnectorContext['auth'], env: {} })
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function fake(handler: (url: URL, init: RequestInit) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: Array<{ url: URL; init: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url, init: init ?? {} })
    const r = handler(url, init ?? {})
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } })
  }) as unknown as typeof fetch
  return calls
}
const provider = () => EVENT_TRIGGER_PROVIDERS.zendesk!
const ops = zendesk.operations
const run = (name: string, input: Record<string, unknown>, c = ctx()) => ops[name].execute(c, input)
const tk = (over: Record<string, unknown> = {}) => ({
  id: 101, subject: 'Printer on fire', description: 'It is burning', status: 'new', priority: 'high', type: 'incident', requester_id: 7, assignee_id: 9,
  tags: ['urgent'], via: { channel: 'email' }, created_at: '2026-11-22T10:00:00Z', updated_at: '2026-11-22T10:00:00Z', custom_fields: [{ id: 1, value: 'private' }], ...over,
})

describe('Zendesk operations', () => {
  it('registers the six operations', () => {
    expect(Object.keys(ops).sort()).toEqual(['create_ticket', 'get_ticket', 'list_comments', 'search_tickets', 'search_users', 'update_ticket'])
  })
  it('validates before any request', async () => {
    const calls = fake(() => ({ body: {} }))
    expect((await run('create_ticket', { subdomain: 'evil.com/x', subject: 's', description: 'd' })).error).toContain('subdomain')
    expect((await run('create_ticket', { subdomain: 'acme', description: 'd' })).error).toContain('subject')
    expect((await run('create_ticket', { subdomain: 'acme', subject: 's' })).error).toContain('description')
    expect((await run('create_ticket', { subdomain: 'acme', subject: 's', description: 'd', requester_email: 'nope' })).error).toContain('email')
    expect((await run('create_ticket', { subdomain: 'acme', subject: 's', description: 'd', priority: 'asap' })).error).toContain('priority')
    expect((await run('create_ticket', { subdomain: 'acme', subject: 's', description: 'd', type: 'bug' })).error).toContain('type')
    expect((await run('create_ticket', { subdomain: 'acme', subject: 's', description: 'd', tags: ['bad tag'] })).error).toContain('Tags')
    expect((await run('search_tickets', { subdomain: 'acme', query: '' })).error).toContain('query')
    expect((await run('search_tickets', { subdomain: 'acme', query: 'x', page: 11 })).error).toContain('page')
    expect((await run('list_comments', { subdomain: 'acme', ticket_id: 0 })).error).toContain('ticket_id')
    expect((await run('search_users', { subdomain: 'acme', query: ' ' })).error).toContain('query')
    expect((await run('search_users', { subdomain: 'acme', query: 'a' }, ctx({}))).error).toContain('agent email')
    expect(calls).toHaveLength(0)
  })
  it('create_ticket posts a bounded ticket to the zendesk.com host', async () => {
    const calls = fake(() => ({ status: 201, body: { ticket: tk() } }))
    const r = await run('create_ticket', { subdomain: 'ACME', subject: 'Printer on fire', description: 'It is burning', requester_email: 'ada@example.com', requester_name: 'Ada', priority: 'high', tags: 'a, b', external_id: 'crm-1' })
    expect(calls[0].url.origin).toBe('https://acme.zendesk.com')
    expect(calls[0].url.pathname).toBe('/api/v2/tickets.json')
    expect(calls[0].init.method).toBe('POST')
    const sent = JSON.parse(String(calls[0].init.body)).ticket
    expect(sent).toMatchObject({ subject: 'Printer on fire', priority: 'high', tags: ['a', 'b'], external_id: 'crm-1', requester: { email: 'ada@example.com', name: 'Ada' } })
    expect(sent.comment).toEqual({ body: 'It is burning', public: true })
    expect(r.data).toMatchObject({ id: 101, created: true, url: 'https://acme.zendesk.com/agent/tickets/101' })
    expect(JSON.stringify(r.data)).not.toContain('private')
  })
  it('search_tickets scopes to tickets and reports paging', async () => {
    const calls = fake(() => ({ body: { results: [{ ...tk(), result_type: 'ticket' }, { id: 5, result_type: 'user' }], count: 40, next_page: 'https://acme.zendesk.com/api/v2/search.json?page=2' } }))
    const r = await run('search_tickets', { subdomain: 'acme', query: 'status<solved', max_results: 9999 })
    const q = calls[0].url.searchParams
    expect(q.get('query')).toBe('type:ticket status<solved')
    expect(q.get('per_page')).toBe('100')
    const data = r.data as { tickets: unknown[]; hasMore: boolean; nextPage: number; count: number }
    expect(data.tickets).toHaveLength(1)
    expect(data).toMatchObject({ hasMore: true, nextPage: 2, count: 40 })
  })
  it('list_comments maps whitelisted fields and the cursor', async () => {
    const calls = fake(() => ({ body: { comments: [{ id: 1, author_id: 7, plain_body: 'Hello', body: '<b>Hello</b>', public: false, created_at: 'x', via: { channel: 'web' }, attachments: [{}, {}], metadata: { ip: '1.2.3.4' } }], meta: { has_more: true, after_cursor: 'cur' } } }))
    const r = await run('list_comments', { subdomain: 'acme', ticket_id: 101, cursor: 'abc' })
    expect(calls[0].url.pathname).toBe('/api/v2/tickets/101/comments.json')
    expect(calls[0].url.searchParams.get('page[after]')).toBe('abc')
    expect(r.data).toMatchObject({ count: 1, hasMore: true, nextCursor: 'cur', comments: [{ id: 1, body: 'Hello', public: false, channel: 'web', attachmentCount: 2 }] })
    expect(JSON.stringify(r.data)).not.toContain('1.2.3.4')
  })
  it('search_users maps users', async () => {
    fake(() => ({ body: { users: [{ id: 3, name: 'Ada', email: 'ada@example.com', role: 'end-user', organization_id: 8, active: true, secret: 'x' }] } }))
    const r = await run('search_users', { subdomain: 'acme', query: 'ada@example.com' })
    expect(r.data).toEqual({ count: 1, users: [{ id: 3, name: 'Ada', email: 'ada@example.com', role: 'end-user', organizationId: 8, active: true, suspended: false }] })
  })
  it('transports status and retry wait on failures', async () => {
    fake(() => ({ status: 429, body: {}, headers: { 'retry-after': '3' } }))
    const r = await run('search_users', { subdomain: 'acme', query: 'a' })
    expect(r.error).toBeTruthy()
    expect(r.status).toBe(429)
    expect(r.retryAfterMs).toBe(3000)
  })
  it('classifies create_ticket as a write and reads as reads', () => {
    expect(ops.create_ticket.description).toContain('Human Approval')
    expect(classifyConnectorOperation('zendesk', 'create_ticket', ops.create_ticket.description).effect).toBe('external_write')
    for (const key of ['search_tickets', 'list_comments', 'search_users']) {
      expect(classifyConnectorOperation('zendesk', key, ops[key].description).effect).toBe('external_read')
    }
  })
})

describe('Zendesk new ticket trigger', () => {
  it('is registered with an event and validates the subdomain', () => {
    expect(EVENT_TRIGGER_PROVIDERS.zendesk).toBeDefined()
    expect(INTEGRATION_EVENTS.zendesk).toBe('new_ticket')
    expect(validateEventTriggerConfig('zendesk', { subdomain: '' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('zendesk', { subdomain: 'acme' })).toEqual([])
  })
  it('baseline fires nothing and remembers the newest id', async () => {
    const calls = fake(() => ({ body: { tickets: [tk({ id: 500 })], meta: { has_more: true, after_cursor: 'z' } } }))
    const r = await provider().poll(ctx() as never, { subdomain: 'acme' }, null)
    expect(r.events).toEqual([])
    expect(r.nextCursor).toEqual({ lastId: '500' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url.searchParams.get('page[size]')).toBe('1')
    expect(calls[0].url.searchParams.get('sort')).toBe('-id')
  })
  it('delivers only unseen tickets oldest first with a whitelisted payload', async () => {
    fake(() => ({ body: { tickets: [tk({ id: 503 }), tk({ id: 502 }), tk({ id: 501 }), tk({ id: 500 })], meta: { has_more: true, after_cursor: 'z' } } }))
    const r = await provider().poll(ctx() as never, { subdomain: 'acme' }, { lastId: '500' })
    expect(r.events.map(e => e.id)).toEqual(['501', '502', '503'])
    expect(r.nextCursor).toEqual({ lastId: '503' })
    const payload = r.events[0].payload as Record<string, unknown>
    expect(payload).toMatchObject({ subject: 'Printer on fire', channel: 'email', url: 'https://acme.zendesk.com/agent/tickets/501' })
    expect(JSON.stringify(payload)).not.toContain('private')
    expect(JSON.stringify(payload)).not.toContain('tok_secret')
  })
  it('keeps the cursor when nothing is new and pages until it reaches a seen ticket', async () => {
    const calls = fake(url => (url.searchParams.get('page[after]')
      ? { body: { tickets: [tk({ id: 498 }), tk({ id: 497 })], meta: { has_more: false } } }
      : { body: { tickets: [tk({ id: 505 }), tk({ id: 504 })], meta: { has_more: true, after_cursor: 'p2' } } }))
    const r = await provider().poll(ctx() as never, { subdomain: 'acme' }, { lastId: '499' })
    expect(calls).toHaveLength(2)
    expect(r.events.map(e => e.id)).toEqual(['504', '505'])
    fake(() => ({ body: { tickets: [tk({ id: 499 })], meta: { has_more: false } } }))
    const idle = await provider().poll(ctx() as never, { subdomain: 'acme' }, { lastId: '499' })
    expect(idle.events).toEqual([])
    expect(idle.nextCursor).toEqual({ lastId: '499' })
  })
  it('classifies failures and refuses a bad subdomain or credential', async () => {
    const poll = (config: Record<string, unknown>, auth?: Record<string, unknown>) => provider().poll(ctx(auth) as never, config, { lastId: '1' })
    const kind = async (p: Promise<unknown>) => { try { await p; return 'ok' } catch (e) { return (e as { kind?: string }).kind } }
    const calls = fake(() => ({ status: 401, body: {} }))
    expect(await kind(poll({ subdomain: 'acme' }))).toBe('auth')
    expect(await kind(poll({ subdomain: 'a/b' }))).toBe('permanent')
    expect(await kind(poll({ subdomain: 'acme' }, {}))).toBe('auth')
    expect(calls).toHaveLength(1)
    fake(() => ({ status: 429, body: {}, headers: { 'retry-after': '2' } }))
    expect(await kind(poll({ subdomain: 'acme' }))).toBe('rate_limited')
    fake(() => ({ status: 503, body: {} }))
    expect(await kind(poll({ subdomain: 'acme' }))).toBe('server')
    fake(() => ({ body: {} }))
    expect(await kind(provider().poll(ctx() as never, { subdomain: 'acme' }, { lastId: 'junk' }))).toBe('permanent')
  })
  it('parseZendeskTickets drops duplicates, junk and seen ids and caps the batch', () => {
    const rows = [tk({ id: 10 }), tk({ id: 10 }), null, { id: 'x' }, tk({ id: 3 }), ...Array.from({ length: 80 }, (_, i) => tk({ id: 100 + i }))]
    const { events } = parseZendeskTickets(rows, 'acme', { lastId: '5' })
    expect(events[0].id).toBe('10')
    expect(new Set(events.map(e => e.id)).size).toBe(events.length)
    expect(events.every(e => BigInt(e.id) > 5n)).toBe(true)
    expect(events.length).toBeLessThanOrEqual(25)
  })
})
