import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { INTEGRATION_EVENTS, isEventTriggerEvent, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { SELF_MANAGED_TOKEN_MINTERS } from '@/services/event-triggers/self-managed-token'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { parseQuickBooksInvoices, quickBooksDateTime } from '@/services/event-triggers/providers/quickbooks'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'oauth2', ...auth }, env: {} }) as unknown as ConnectorContext

describe('QuickBooks registration', () => {
  it('is registered as a new_invoice trigger, appears in the picker and has a token exchange', () => {
    expect(isEventTriggerIntegration('quickbooks')).toBe(true)
    expect(isEventTriggerEvent('new_invoice')).toBe(true)
    expect(INTEGRATION_EVENTS.quickbooks).toBe('new_invoice')
    expect(EVENT_TRIGGER_PROVIDERS.quickbooks).toBeDefined()
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === 'quickbooks')).toBe(true)
    expect(SELF_MANAGED_TOKEN_MINTERS.quickbooks).toBeDefined()
  })
})

describe('QuickBooks invoice parsing', () => {
  it('formats the query date-time with an explicit offset', () => {
    expect(quickBooksDateTime(T('2026-12-19T08:00:00.987Z'))).toBe('2026-12-19T08:00:00+00:00')
  })

  it('delivers invoices created at or after the cursor, oldest first, skipping seen ones and edits to old invoices', () => {
    const invoices = [
      { Id: '103', DocNumber: '1003', TxnDate: '2026-12-19', DueDate: '2027-01-18', TotalAmt: 250.5, Balance: 250.5, CurrencyRef: { value: 'USD' }, CustomerRef: { value: '58', name: 'Amy Lauterbach' }, BillEmail: { Address: 'amy@x.test' }, MetaData: { CreateTime: '2026-12-19T00:30:00-08:00', LastUpdatedTime: '2026-12-19T00:30:00-08:00' } },
      { Id: '102', DocNumber: '1002', TotalAmt: '12', MetaData: { CreateTime: '2026-12-19T08:10:00+00:00' } },
      { Id: '101', DocNumber: '1001', MetaData: { CreateTime: '2026-12-01T08:00:00+00:00', LastUpdatedTime: '2026-12-19T08:20:00+00:00' } },
      { Id: '100', DocNumber: '1000', MetaData: { CreateTime: '2026-12-19T08:00:00+00:00' } },
    ]
    const events = parseQuickBooksInvoices({ QueryResponse: { Invoice: invoices } }, { since: T('2026-12-19T08:00:00Z'), seen: ['100'] })
    expect(events.map(event => event.id)).toEqual(['102', '103'])
    expect(events[0].payload).toMatchObject({ number: '1002', total: null, balance: null, customerName: '' })
    expect(events[1].payload).toMatchObject({ id: '103', number: '1003', customerId: '58', customerName: 'Amy Lauterbach', email: 'amy@x.test', invoiceDate: '2026-12-19', dueDate: '2027-01-18', total: 250.5, balance: 250.5, currency: 'USD' })
  })

  it('tolerates an empty QueryResponse and malformed bodies', () => {
    for (const body of [{}, { QueryResponse: {} }, { QueryResponse: { Invoice: null } }, { QueryResponse: { Invoice: 'x' } }, null, 'x']) {
      expect(parseQuickBooksInvoices(body, { since: 0, seen: [] })).toEqual([])
    }
  })
})

describe('QuickBooks provider requests', () => {
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  const mock = (respond: (url: string, init?: RequestInit) => Response) => {
    const calls: { url: string; headers: Record<string, string>; body?: string }[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined })
      return respond(String(input), init)
    }) as unknown as typeof fetch
    return calls
  }
  const provider = EVENT_TRIGGER_PROVIDERS.quickbooks!
  const good = ctx({ accessToken: 'qb_secret', realmId: '9130' })
  const cursor = { since: T('2026-12-19T08:00:10Z'), seen: [] as string[] }

  it('does not call QuickBooks to baseline, then asks for invoices created since the cursor, oldest first', async () => {
    const calls = mock(() => json({ QueryResponse: {} }))
    const baseline = await provider.poll(good, {}, null)
    expect(baseline.events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(good, {}, cursor)
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://quickbooks.api.intuit.com/v3/company/9130/query')
    expect(url.searchParams.get('query')).toBe("select * from Invoice where MetaData.CreateTime >= '2026-12-19T08:00:09+00:00' order by MetaData.CreateTime asc maxresults 100")
    expect(calls[0].url).not.toContain('qb_secret')
    expect(calls[0].headers.Authorization).toBe('Bearer qb_secret')
  })

  it('accepts the realm_id alias and encodes the company id', async () => {
    const calls = mock(() => json({ QueryResponse: {} }))
    await provider.poll(ctx({ accessToken: 't', realm_id: 'a/b c' }), {}, cursor)
    expect(new URL(calls[0].url).pathname).toBe('/v3/company/a%2Fb%20c/query')
  })

  it('returns the invoice, advances the cursor and never leaks the token', async () => {
    mock(() => json({ QueryResponse: { Invoice: [{ Id: '555', DocNumber: '77', TotalAmt: 10, MetaData: { CreateTime: '2026-12-19T08:30:00+00:00' } }] } }))
    const result = await provider.poll(good, {}, cursor)
    expect(result.events.map(event => event.id)).toEqual(['555'])
    expect(result.nextCursor).toEqual({ since: T('2026-12-19T08:30:00Z'), seen: ['555'] })
    expect(JSON.stringify(result)).not.toContain('qb_secret')
  })

  it('fails without sending anything when the credential has no company id', async () => {
    const calls = mock(() => json({ QueryResponse: {} }))
    await expect(provider.poll(ctx({ accessToken: 't' }), {}, cursor)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({ accessToken: 't' }), {}, null)).rejects.toMatchObject({ kind: 'permanent' })
    expect(calls).toHaveLength(0)
  })

  it('reports an empty credential as an auth problem', async () => {
    await expect(provider.poll(ctx({ realmId: '9130' }), {}, null)).rejects.toMatchObject({ kind: 'auth' })
  })

  it('classifies failures: rejected token is auth, throttling is rate limited, bad query is permanent, outage is server', async () => {
    mock(() => json({ Fault: { Error: [{ Message: 'message=AuthenticationFailed' }], type: 'AUTHENTICATION' } }, 401))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({ Fault: { Error: [{ Message: 'ThrottleExceeded' }] } }, 429))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({ Fault: { Error: [{ Message: 'QueryParserError' }] } }, 400))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'permanent' })
    mock(() => json({}, 503))
    await expect(provider.poll(good, {}, cursor)).rejects.toMatchObject({ kind: 'server' })
  })

  it('repairs a damaged cursor instead of crashing', async () => {
    mock(() => json({ QueryResponse: {} }))
    const result = await provider.poll(good, {}, { since: 'nope', seen: 7 })
    expect(result.events).toEqual([])
    expect(typeof (result.nextCursor as { since: number }).since).toBe('number')
  })

  it('end to end: the real token exchange, then the real trigger, saving the rotated refresh token', async () => {
    const saved: Record<string, string>[] = []
    const calls = mock(url => url.startsWith('https://oauth.platform.intuit.com/')
      ? json({ access_token: 'at-new', refresh_token: 'rt-rotated', expires_in: 3600 })
      : json({ QueryResponse: { Invoice: [{ Id: '9', DocNumber: '9', MetaData: { CreateTime: '2026-12-19T08:40:00+00:00' } }] } }))
    const credential = { ...ctx({ clientId: 'app-id', clientSecret: 'app-secret', refresh_token: 'rt-old', realmId: '9130' }), persistCredentialFields: async (fields: Record<string, string>) => { saved.push(fields) } } as ConnectorContext
    const minted = await SELF_MANAGED_TOKEN_MINTERS.quickbooks!(credential)
    expect(minted).toBe('at-new')
    expect(saved).toEqual([{ refresh_token: 'rt-rotated' }])
    const exchange = new URLSearchParams(calls[0].body)
    expect(exchange.get('grant_type')).toBe('refresh_token')
    expect(exchange.get('refresh_token')).toBe('rt-old')
    expect(exchange.get('client_id')).toBe('app-id')

    const result = await provider.poll(ctx({ accessToken: String(minted), realmId: '9130' }), {}, cursor)
    expect(calls[1].headers.Authorization).toBe('Bearer at-new')
    expect(result.events.map(event => event.id)).toEqual(['9'])
    expect(JSON.stringify(result)).not.toContain('at-new')
    expect(JSON.stringify(result)).not.toContain('rt-rotated')
  })
})
