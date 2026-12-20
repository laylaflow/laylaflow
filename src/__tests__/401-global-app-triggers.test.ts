import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { INTEGRATION_EVENTS, isEventTriggerEvent, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { pickFresh, parseWindowCursor, startWindowCursor } from '@/services/event-triggers/providers/window-cursor'
import { decimalAmount, parseStripeEvents } from '@/services/event-triggers/providers/stripe'
import { parseHubspotContacts } from '@/services/event-triggers/providers/hubspot'
import { parseBrevoContacts } from '@/services/event-triggers/providers/brevo'
import { parseTwilioMessages } from '@/services/event-triggers/providers/twilio'
import { parseSquarespaceOrders } from '@/services/event-triggers/providers/squarespace'
import { parseOutlookMessages } from '@/services/event-triggers/providers/outlook'
import { parseZohoLeads } from '@/services/event-triggers/providers/zoho-crm'
import type { ConnectorContext } from '@/services/connectors/types'

const NEW = [['stripe', 'new_transaction'], ['hubspot', 'new_contact'], ['twilio', 'new_message'], ['brevo', 'new_contact'], ['squarespace', 'new_order'], ['outlook', 'new_email'], ['zoho_crm', 'new_lead']] as const
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)

describe('registration', () => {
  for (const [id, event] of NEW) {
    it(`${id} is registered with ${event} and appears in the picker`, () => {
      expect(isEventTriggerIntegration(id)).toBe(true)
      expect(isEventTriggerEvent(event)).toBe(true)
      expect(INTEGRATION_EVENTS[id]).toBe(event)
      expect(EVENT_TRIGGER_PROVIDERS[id]).toBeDefined()
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id)).toBe(true)
    })
  }
})

describe('window cursor', () => {
  const rows = [
    { id: 'c', at: T('2026-01-01T00:00:20Z') }, { id: 'b', at: T('2026-01-01T00:00:10Z') },
    { id: 'd', at: T('2026-01-01T00:00:10Z') }, { id: 'a', at: T('2026-01-01T00:00:05Z') }, { id: 'c', at: T('2026-01-01T00:00:20Z') },
  ]
  const pick = (cursor: { since: number; seen: string[] }) => pickFresh(rows, cursor, row => row.at, row => row.id, row => ({ id: row.id }))
  it('skips older and already-seen rows, keeps same-time rows, drops duplicates, oldest first', () => {
    const events = pick({ since: T('2026-01-01T00:00:10Z'), seen: ['b'] })
    expect(events.map(event => event.id)).toEqual(['d', 'c'])
    expect(pick(events[1].cursor as { since: number; seen: string[] })).toEqual([])
  })
  it('caps one poll and resumes with the rest', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `r${String(i).padStart(2, '0')}`, at: 1000 + i }))
    const first = pickFresh(many, { since: 0, seen: [] }, row => row.at, row => row.id, row => ({ id: row.id }))
    expect(first).toHaveLength(25)
    const second = pickFresh(many, first[24].cursor as { since: number; seen: string[] }, row => row.at, row => row.id, row => ({ id: row.id }))
    expect(second.map(event => event.id)).toEqual(many.slice(25).map(row => row.id))
  })
  it('repairs a damaged cursor instead of crashing', () => {
    expect(parseWindowCursor({ since: 'x', seen: [1, 'a'] }, 5)).toEqual({ since: 5, seen: ['a'] })
    expect(startWindowCursor(7)).toEqual({ since: 7, seen: [] })
  })
})

describe('Stripe new payment', () => {
  it('reads succeeded charge events only, with decimal amounts for every currency kind', () => {
    const charge = (id: string, amount: number, currency: string) => ({ id, amount, currency, customer: 'cus_1', billing_details: { email: 'a@x.test', name: 'Ada' }, metadata: { order: '7' } })
    const body = { data: [
      { type: 'charge.succeeded', created: 200, data: { object: charge('ch_2', 1999, 'usd') } },
      { type: 'charge.failed', created: 150, data: { object: charge('ch_f', 100, 'usd') } },
      { type: 'charge.succeeded', created: 100, data: { object: charge('ch_1', 500, 'jpy') } },
    ] }
    const events = parseStripeEvents(body, { since: 0, seen: [] })
    expect(events.map(event => event.id)).toEqual(['ch_1', 'ch_2'])
    expect(events[1].payload).toMatchObject({ amount: 1999, amountDecimal: '19.99', currency: 'USD', email: 'a@x.test', metadata: { order: '7' } })
    expect(events[0].payload).toMatchObject({ amountDecimal: '500', currency: 'JPY' })
    expect(decimalAmount(1234567, 'kwd')).toBe('1234.567')
  })
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  it('does not call Stripe to baseline, asks for charge.succeeded events afterwards, and never leaks the key', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => { urls.push(String(input)); return json({ data: [{ type: 'charge.succeeded', created: 4_000_000_000, data: { object: { id: 'ch_9', amount: 100, currency: 'usd' } } }] }) }) as unknown as typeof fetch
    const ctx = { auth: { type: 'api_key', apiKey: 'sk_live_secret' }, env: {} } as unknown as ConnectorContext
    const provider = EVENT_TRIGGER_PROVIDERS.stripe!
    const baseline = await provider.poll(ctx, {}, null)
    expect(urls).toHaveLength(0)
    const result = await provider.poll(ctx, {}, baseline.nextCursor)
    expect(decodeURIComponent(urls[0])).toContain('type=charge.succeeded')
    expect(decodeURIComponent(urls[0])).toContain('created[gte]=')
    expect(result.events.map(event => event.id)).toEqual(['ch_9'])
    expect(JSON.stringify(result)).not.toContain('sk_live_secret')
  })
})

describe('HubSpot, Brevo, Squarespace, Outlook, Twilio parsing', () => {
  it('HubSpot contacts by created time', () => {
    const events = parseHubspotContacts({ results: [
      { id: '2', properties: { email: 'b@x.test', createdate: '2026-01-02T00:00:00Z', firstname: 'B' } },
      { id: '1', properties: { email: 'a@x.test', createdate: '2026-01-01T00:00:00Z' } },
    ] }, { since: T('2026-01-01T00:00:00Z'), seen: ['1'] })
    expect(events.map(event => event.id)).toEqual(['2'])
    expect(events[0].payload).toMatchObject({ email: 'b@x.test', firstName: 'B' })
  })
  it('Brevo contacts with numeric ids', () => {
    const events = parseBrevoContacts({ contacts: [{ id: 11, email: 'a@x.test', createdAt: '2026-01-02T00:00:00.000Z', attributes: { FIRSTNAME: 'Ada' }, listIds: [3] }] }, { since: 0, seen: [] })
    expect(events[0]).toMatchObject({ id: '11', payload: { email: 'a@x.test', firstName: 'Ada', listIds: [3] } })
  })
  it('Twilio only delivers messages the account received', () => {
    const events = parseTwilioMessages({ messages: [
      { sid: 'SM1', direction: 'inbound', from: '+1555', to: '+1666', body: 'hi', date_sent: 'Fri, 02 Jan 2026 00:00:00 +0000', num_media: '0' },
      { sid: 'SM2', direction: 'outbound-api', from: '+1666', to: '+1555', body: 'reply', date_sent: 'Fri, 02 Jan 2026 00:00:05 +0000' },
    ] }, { since: 0, seen: [] })
    expect(events.map(event => event.id)).toEqual(['SM1'])
    expect(events[0].payload).toMatchObject({ from: '+1555', body: 'hi' })
  })
  it('Squarespace delivers orders created after the cursor, not old orders that were edited', () => {
    const events = parseSquarespaceOrders({ result: [
      { id: 'new', orderNumber: '1002', createdOn: '2026-01-02T00:00:00Z', customerEmail: 'a@x.test', grandTotal: { value: '10.00', currency: 'USD' }, lineItems: [{ productName: 'Hat', quantity: 2 }] },
      { id: 'old', orderNumber: '1001', createdOn: '2025-12-01T00:00:00Z' },
    ] }, { since: T('2026-01-01T00:00:00Z'), seen: [] })
    expect(events.map(event => event.id)).toEqual(['new'])
    expect(events[0].payload).toMatchObject({ orderNumber: '1002', total: '10.00', items: [{ name: 'Hat', quantity: 2 }] })
  })
  it('Outlook mail with sender, recipients and a preview', () => {
    const events = parseOutlookMessages({ value: [{ id: 'm1', subject: 'Invoice', from: { emailAddress: { address: 'boss@x.test' } }, toRecipients: [{ emailAddress: { address: 'me@x.test' } }], receivedDateTime: '2026-01-02T00:00:00Z', bodyPreview: 'Please pay', hasAttachments: true }] }, { since: 0, seen: [] })
    expect(events[0].payload).toMatchObject({ from: 'boss@x.test', to: ['me@x.test'], preview: 'Please pay', hasAttachments: true })
  })
})

describe('provider requests', () => {
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  const capture = (body: unknown) => {
    const calls: { url: string; init?: RequestInit }[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(input), init }); return json(body) }) as unknown as typeof fetch
    return calls
  }
  const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'api_key', ...auth }, env: {} }) as unknown as ConnectorContext
  it('Outlook asks Graph for the inbox only, oldest first, with real $ options', async () => {
    const calls = capture({ value: [] })
    const provider = EVENT_TRIGGER_PROVIDERS.outlook!
    const baseline = await provider.poll(ctx({ accessToken: 'tok' }), {}, null)
    await provider.poll(ctx({ accessToken: 'tok' }), {}, baseline.nextCursor)
    expect(calls[0].url).toContain('https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$filter=')
    expect(decodeURIComponent(calls[0].url)).toContain('$orderby=receivedDateTime asc')
  })
  it('HubSpot searches contacts by created date with a POST body', async () => {
    const calls = capture({ results: [] })
    const provider = EVENT_TRIGGER_PROVIDERS.hubspot!
    const baseline = await provider.poll(ctx({ accessToken: 'tok' }), {}, null)
    await provider.poll(ctx({ accessToken: 'tok' }), {}, baseline.nextCursor)
    expect(calls[0].init?.method).toBe('POST')
    expect(String(calls[0].init?.body)).toContain('"propertyName":"createdate"')
    expect(String(calls[0].init?.body)).toContain('"direction":"ASCENDING"')
  })
  it('Twilio needs an Account SID, sends it only in the path and a Basic header, and checks the shape', async () => {
    const calls = capture({ messages: [] })
    const provider = EVENT_TRIGGER_PROVIDERS.twilio!
    const good = ctx({ username: `AC${'a'.repeat(32)}`, password: 'authsecret' })
    const baseline = await provider.poll(good, {}, null)
    await provider.poll(good, {}, baseline.nextCursor)
    expect(calls[0].url).toContain(`/Accounts/AC${'a'.repeat(32)}/Messages.json`)
    expect(calls[0].url).not.toContain('authsecret')
    await expect(provider.poll(ctx({ username: '../x', password: 'p' }), {}, null)).rejects.toMatchObject({ kind: 'permanent' })
  })
  it('Brevo and Squarespace send their own auth headers', async () => {
    const calls = capture({ contacts: [], result: [] })
    for (const [id, auth, header] of [['brevo', { apiKey: 'k1' }, 'api-key'], ['squarespace', { accessToken: 'k2' }, 'Authorization']] as const) {
      const provider = EVENT_TRIGGER_PROVIDERS[id]!
      const baseline = await provider.poll(ctx(auth), {}, null)
      await provider.poll(ctx(auth), {}, baseline.nextCursor)
      expect(Object.keys((calls[calls.length - 1].init?.headers ?? {}) as Record<string, string>)).toContain(header)
    }
  })
  it('every provider reports an auth problem when the credential is empty', async () => {
    for (const [id] of NEW) {
      await expect(EVENT_TRIGGER_PROVIDERS[id]!.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: expect.stringMatching(/auth|permanent/) })
    }
  })
})

describe('Zoho CRM new lead', () => {
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'oauth2', ...auth }, env: {} }) as unknown as ConnectorContext
  const mock = (respond: () => Response) => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> })
      return respond()
    }) as unknown as typeof fetch
    return calls
  }
  const provider = EVENT_TRIGGER_PROVIDERS.zoho_crm!

  it('delivers leads created at or after the cursor, not old leads that were edited, oldest first', () => {
    const events = parseZohoLeads({ data: [
      { id: '30', First_Name: 'Cy', Last_Name: 'C', Email: 'c@x.test', Created_Time: '2026-01-03T10:00:00+01:00', Owner: { name: 'Sam', id: '9' }, Lead_Status: 'Not Contacted' },
      { id: '20', Last_Name: 'B', Email: 'b@x.test', Created_Time: '2026-01-02T00:00:00+00:00', Company: 'Acme', Lead_Source: 'Web' },
      { id: '10', Last_Name: 'Old', Created_Time: '2025-12-01T00:00:00+00:00' },
      { id: 5, Last_Name: 'Numeric', Created_Time: '2026-01-02T12:00:00+00:00' },
    ] }, { since: T('2026-01-01T00:00:00Z'), seen: [] })
    expect(events.map(event => event.id)).toEqual(['20', '5', '30'])
    expect(events[0].payload).toMatchObject({ lastName: 'B', email: 'b@x.test', company: 'Acme', leadSource: 'Web' })
    expect(events[2].payload).toMatchObject({ firstName: 'Cy', owner: 'Sam', leadStatus: 'Not Contacted' })
  })

  it('tolerates an empty, missing or malformed data list', () => {
    for (const body of [{}, { data: null }, { data: 'x' }, null, 'x']) expect(parseZohoLeads(body, { since: 0, seen: [] })).toEqual([])
  })

  it('does not call Zoho to baseline, then asks for the newest-created leads', async () => {
    const calls = mock(() => json({ data: [] }))
    const baseline = await provider.poll(ctx({ accessToken: 'zoho_secret' }), {}, null)
    expect(calls).toHaveLength(0)
    const since = T('2026-12-19T08:00:10Z')
    await provider.poll(ctx({ accessToken: 'zoho_secret' }), {}, { since, seen: [] })
    expect(baseline.events).toEqual([])
    expect(calls[0].url.startsWith('https://www.zohoapis.com/crm/v2/Leads?')).toBe(true)
    expect(decodeURIComponent(calls[0].url)).toContain('sort_by=Created_Time')
    expect(decodeURIComponent(calls[0].url)).toContain('sort_order=desc')
    expect(calls[0].url).not.toContain('zoho_secret')
    expect(decodeURIComponent(calls[0].url)).toContain('per_page=200')
    expect(calls[0].headers.Authorization).toBe('Zoho-oauthtoken zoho_secret')
    expect(Object.keys(calls[0].headers)).not.toContain('If-Modified-Since')
  })

  it('uses the credential data centre', async () => {
    const calls = mock(() => json({ data: [] }))
    await provider.poll(ctx({ accessToken: 't', region: 'eu' }), {}, { since: 1, seen: [] })
    await provider.poll(ctx({ accessToken: 't', dc: 'in' }), {}, { since: 1, seen: [] })
    expect(calls.map(call => new URL(call.url).host)).toEqual(['www.zohoapis.eu', 'www.zohoapis.in'])
  })

  it('treats 204 (no leads at all) as no new leads and keeps the cursor', async () => {
    const cursor = { since: T('2026-12-19T08:00:00Z'), seen: ['9'] }
    mock(() => new Response(null, { status: 204 }))
    const result = await provider.poll(ctx({ accessToken: 't' }), {}, cursor)
    expect(result.events).toEqual([])
    expect(result.nextCursor).toEqual(cursor)
  })

  it('returns the lead, advances the cursor and never leaks the token', async () => {
    mock(() => json({ data: [{ id: '77', Last_Name: 'New', Created_Time: '2026-12-19T08:30:00+00:00' }] }))
    const result = await provider.poll(ctx({ accessToken: 'zoho_secret' }), {}, { since: T('2026-12-19T08:00:00Z'), seen: [] })
    expect(result.events.map(event => event.id)).toEqual(['77'])
    expect(result.nextCursor).toEqual({ since: T('2026-12-19T08:30:00Z'), seen: ['77'] })
    expect(JSON.stringify(result)).not.toContain('zoho_secret')
  })

  it('classifies a rejected token as an auth failure and an outage as a server failure', async () => {
    mock(() => json({ code: 'INVALID_TOKEN' }, 401))
    await expect(provider.poll(ctx({ accessToken: 't' }), {}, { since: 1, seen: [] })).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 503))
    await expect(provider.poll(ctx({ accessToken: 't' }), {}, { since: 1, seen: [] })).rejects.toMatchObject({ kind: 'server' })
  })

  it('repairs a damaged cursor instead of crashing', async () => {
    mock(() => json({ data: [] }))
    const result = await provider.poll(ctx({ accessToken: 't' }), {}, { since: 'nope', seen: 7 })
    expect(result.events).toEqual([])
    expect(typeof (result.nextCursor as { since: number }).since).toBe('number')
  })
})
