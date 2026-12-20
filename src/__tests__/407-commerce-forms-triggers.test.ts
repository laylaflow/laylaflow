import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { parseSquarePayments } from '@/services/event-triggers/providers/square'
import { parseRazorpayPayments } from '@/services/event-triggers/providers/razorpay'
import { chargebeeSiteFromBaseUrl, parseChargebeeSubscriptions } from '@/services/event-triggers/providers/chargebee'
import { parseWufooCursor, parseWufooEntries } from '@/services/event-triggers/providers/wufoo'
import { parseEventbriteAttendees } from '@/services/event-triggers/providers/eventbrite'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const NOW = T('2026-12-19T12:00:00Z')
const SINCE = T('2026-12-19T10:00:00Z')
const cur = { since: SINCE, seen: [] as string[] }
const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'api_key', ...auth }, env: {} }) as unknown as ConnectorContext
const original = globalThis.fetch
beforeEach(() => { setSystemTime(new Date(NOW)) })
afterEach(() => { globalThis.fetch = original; setSystemTime() })
const mock = (respond: (url: string) => Response) => {
  const calls: { url: string; headers: Record<string, string> }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> })
    return respond(String(input))
  }) as unknown as typeof fetch
  return calls
}
const failures = async (poll: () => Promise<unknown>) => {
  for (const [status, kind] of [[401, 'auth'], [429, 'rate_limited'], [503, 'server']] as const) {
    mock(() => json({}, status))
    await expect(poll()).rejects.toMatchObject({ kind })
  }
}
const sec = (iso: string) => Math.floor(T(iso) / 1000)

describe('registration', () => {
  it('all five are registered, in the picker, and described in the manifest', () => {
    const expected = { square: 'new_transaction', razorpay: 'new_transaction', chargebee: 'new_subscription', wufoo: 'new_response', eventbrite: 'new_attendee' } as const
    for (const [id, event] of Object.entries(expected)) {
      expect(EVENT_TRIGGER_PROVIDERS[id as keyof typeof expected]).toBeDefined()
      expect(INTEGRATION_EVENTS[id as keyof typeof expected]).toBe(event)
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id)).toBe(true)
      expect(loadIntegrationManifest(id)?.triggers.length ?? 0).toBeGreaterThan(0)
    }
  })
  it('validates the required settings', () => {
    expect(validateEventTriggerConfig('wufoo', {})).toHaveLength(1)
    expect(validateEventTriggerConfig('wufoo', { formHash: 'z1x2y3', subdomain: 'acme' })).toEqual([])
    expect(validateEventTriggerConfig('wufoo', { formHash: 'z1x2y3', subdomain: 'a/b' })).toHaveLength(1)
    expect(validateEventTriggerConfig('eventbrite', {})).toHaveLength(1)
    expect(validateEventTriggerConfig('eventbrite', { eventId: '123456789' })).toEqual([])
    expect(validateEventTriggerConfig('chargebee', {})).toEqual([])
    expect(validateEventTriggerConfig('chargebee', { site: 'a.b' })).toHaveLength(1)
  })
})

describe('Square', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.square!
  const pay = (id: string, created: string, extra: Record<string, unknown> = {}) => ({ id, status: 'COMPLETED', created_at: created, amount_money: { amount: 2500, currency: 'USD' }, source_type: 'CARD', buyer_email_address: 'b@x.test', order_id: 'o1', ...extra })
  it('delivers completed payments since the cursor once, oldest first', () => {
    const events = parseSquarePayments({ payments: [pay('c', '2026-12-19T11:00:00Z'), pay('b', '2026-12-19T10:30:00Z'), pay('old', '2026-12-19T09:00:00Z'), pay('x', '2026-12-19T11:30:00Z', { status: 'APPROVED' }), pay('s', '2026-12-19T10:00:00Z')] }, { since: SINCE, seen: ['s'] })
    expect(events.map(e => e.id)).toEqual(['b', 'c'])
    expect(events[0].payload).toMatchObject({ id: 'b', amount: 2500, amountDecimal: '25.00', currency: 'USD', buyerEmail: 'b@x.test', orderId: 'o1' })
    for (const body of [{}, null, 'x', { payments: 'x' }]) expect(parseSquarePayments(body, { since: 0, seen: [] })).toEqual([])
  })
  it('baselines with no call, then queries begin_time and picks the sandbox host', async () => {
    const calls = mock(() => json({ payments: [] }))
    expect((await provider.poll(ctx({ accessToken: 'sq_secret' }), {}, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(ctx({ accessToken: 'sq_secret' }), {}, cur)
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://connect.squareup.com/v2/payments')
    expect(url.searchParams.get('begin_time')).toBe('2026-12-19T10:00:00.000Z')
    expect(url.searchParams.get('sort_order')).toBe('ASC')
    expect(calls[0].headers.Authorization).toBe('Bearer sq_secret')
    expect(calls[0].url).not.toContain('sq_secret')
    await provider.poll(ctx({ apiKey: 'k', environment: 'sandbox' }), {}, cur)
    expect(calls[1].url.startsWith('https://connect.squareupsandbox.com/')).toBe(true)
  })
  it('follows the page cursor and classifies failures', async () => {
    let n = 0
    const calls = mock(() => json(n++ === 0 ? { payments: [pay('a', '2026-12-19T10:10:00Z')], cursor: 'PC' } : { payments: [pay('b', '2026-12-19T10:20:00Z')] }))
    const result = await provider.poll(ctx({ accessToken: 't' }), {}, cur)
    expect(new URL(calls[1].url).searchParams.get('cursor')).toBe('PC')
    expect(result.events.map(e => e.id)).toEqual(['a', 'b'])
    await expect(provider.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: 'auth' })
    await failures(() => provider.poll(ctx({ accessToken: 't' }), {}, cur))
  })
})

describe('Razorpay', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.razorpay!
  const pay = (id: string, created: string, extra: Record<string, unknown> = {}) => ({ id, status: 'captured', created_at: sec(created), amount: 49900, currency: 'INR', method: 'upi', email: 'r@x.test', contact: '+9199', order_id: 'order_1', notes: { a: 1 }, ...extra })
  it('delivers captured payments since the cursor once, with paise and rupee amounts', () => {
    const events = parseRazorpayPayments({ items: [pay('p3', '2026-12-19T11:00:00Z'), pay('p2', '2026-12-19T10:30:00Z'), pay('p1', '2026-12-19T09:00:00Z'), pay('pf', '2026-12-19T11:30:00Z', { status: 'failed' })] }, cur)
    expect(events.map(e => e.id)).toEqual(['p2', 'p3'])
    expect(events[0].payload).toMatchObject({ id: 'p2', amount: 49900, amountDecimal: '499.00', currency: 'INR', method: 'upi', email: 'r@x.test', paidAt: '2026-12-19T10:30:00.000Z' })
    for (const body of [{}, null, 'x', { items: 'x' }, { items: [{ id: 'a', status: 'captured' }] }]) expect(parseRazorpayPayments(body, { since: 0, seen: [] })).toEqual([])
  })
  it('needs both keys; sends Basic auth in the header only; sends from/to in seconds', async () => {
    const calls = mock(() => json({ items: [] }))
    await expect(provider.poll(ctx({ apiKey: 'rzp_key' }), {}, null)).rejects.toMatchObject({ kind: 'auth' })
    expect((await provider.poll(ctx({ apiKey: 'rzp_key', password: 'rzp_secret' }), {}, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(ctx({ key_id: 'rzp_key', key_secret: 'rzp_secret' }), {}, cur)
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://api.razorpay.com/v1/payments')
    expect(url.searchParams.get('from')).toBe(String(sec('2026-12-19T10:00:00Z')))
    expect(url.searchParams.get('to')).toBe(String(sec('2026-12-19T12:00:00Z')))
    expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from('rzp_key:rzp_secret').toString('base64')}`)
    expect(calls[0].url).not.toContain('rzp_secret')
  })
  it('pages with skip and classifies failures', async () => {
    const full = Array.from({ length: 100 }, (_, i) => pay(`f${i}`, '2026-12-19T11:00:00Z'))
    let n = 0
    const calls = mock(() => json({ items: n++ === 0 ? full : [pay('last', '2026-12-19T10:30:00Z')] }))
    await provider.poll(ctx({ apiKey: 'k', password: 's' }), {}, cur)
    expect(new URL(calls[1].url).searchParams.get('skip')).toBe('100')
    await failures(() => provider.poll(ctx({ apiKey: 'k', password: 's' }), {}, cur))
  })
})

describe('Chargebee', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.chargebee!
  const sub = (id: string, created: string) => ({ subscription: { id, status: 'active', customer_id: 'c1', plan_id: 'pro', currency_code: 'USD', created_at: sec(created) }, customer: { id: 'c1', email: 'c@x.test', first_name: 'Ada', last_name: 'L' } })
  it('reads the site from a base URL, only for chargebee hosts', () => {
    expect(chargebeeSiteFromBaseUrl('https://acme.chargebee.com/api/v2')).toBe('acme')
    expect(chargebeeSiteFromBaseUrl('https://acme.chargebee.com')).toBe('acme')
    for (const bad of ['http://acme.chargebee.com', 'https://evil.com/acme.chargebee.com', 'https://acme.chargebee.com.evil.com', 5, undefined]) expect(chargebeeSiteFromBaseUrl(bad)).toBe('')
  })
  it('delivers subscriptions created since the cursor once, oldest first', () => {
    const events = parseChargebeeSubscriptions({ list: [sub('s3', '2026-12-19T11:00:00Z'), sub('s2', '2026-12-19T10:30:00Z'), sub('s1', '2026-12-19T09:00:00Z'), {}, null] }, cur)
    expect(events.map(e => e.id)).toEqual(['s2', 's3'])
    expect(events[0].payload).toMatchObject({ id: 's2', status: 'active', customerId: 'c1', customerEmail: 'c@x.test', customerName: 'Ada L', planId: 'pro', currency: 'USD', createdAt: '2026-12-19T10:30:00.000Z' })
    for (const body of [{}, null, 'x', { list: 'x' }]) expect(parseChargebeeSubscriptions(body, { since: 0, seen: [] })).toEqual([])
  })
  it('uses the configured site or the base URL, key as Basic username, filters by created_at', async () => {
    const calls = mock(() => json({ list: [] }))
    await expect(provider.poll(ctx({ username: 'cb_key' }), {}, null)).rejects.toMatchObject({ kind: 'permanent' })
    expect((await provider.poll(ctx({ username: 'cb_key' }), { site: 'acme' }, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(ctx({ username: 'cb_key', baseUrl: 'https://beta.chargebee.com/api/v2' }), {}, cur)
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://beta.chargebee.com/api/v2/subscriptions')
    expect(url.searchParams.get('created_at[after]')).toBe(String(sec('2026-12-19T10:00:00Z') - 1))
    expect(url.searchParams.get('sort_by[asc]')).toBe('created_at')
    expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from('cb_key:').toString('base64')}`)
    expect(calls[0].url).not.toContain('cb_key')
    await provider.poll(ctx({ username: 'cb_key', baseUrl: 'https://beta.chargebee.com/api/v2' }), { site: 'acme' }, cur)
    expect(calls[1].url.startsWith('https://acme.chargebee.com/')).toBe(true)
  })
  it('pages with next_offset and classifies failures', async () => {
    let n = 0
    const calls = mock(() => json(n++ === 0 ? { list: [sub('a', '2026-12-19T10:10:00Z')], next_offset: '["x"]' } : { list: [sub('b', '2026-12-19T10:20:00Z')] }))
    const result = await provider.poll(ctx({ username: 'k' }), { site: 'acme' }, cur)
    expect(new URL(calls[1].url).searchParams.get('offset')).toBe('["x"]')
    expect(result.events.map(e => e.id)).toEqual(['a', 'b'])
    await expect(provider.poll(ctx({}), { site: 'acme' }, null)).rejects.toMatchObject({ kind: 'auth' })
    await failures(() => provider.poll(ctx({ username: 'k' }), { site: 'acme' }, cur))
  })
})

describe('Wufoo', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.wufoo!
  const config = { formHash: 'z1x2y3', subdomain: 'acme' }
  const entry = (id: number, extra: Record<string, unknown> = {}) => ({ EntryId: String(id), Field1: 'Ada', Field2: '', Field3: 'ada@x.test', DateCreated: '2026-12-19 10:15:00', CreatedBy: 'public', LastPage: '1', ...extra })
  it('keeps entries above the cursor id, oldest first, with non-empty fields only', () => {
    const events = parseWufooEntries({ Entries: [entry(12), entry(11), entry(10), { EntryId: 'x' }, null] }, { lastId: 10 })
    expect(events.map(e => e.id)).toEqual(['11', '12'])
    expect(events[0].payload).toEqual({ entryId: 11, dateCreated: '2026-12-19 10:15:00', createdBy: 'public', fields: { Field1: 'Ada', Field3: 'ada@x.test' } })
    expect(events[1].cursor).toEqual({ lastId: 12 })
    for (const body of [{}, null, 'x', { Entries: 'x' }]) expect(parseWufooEntries(body, { lastId: 0 })).toEqual([])
    expect(parseWufooCursor({ lastId: 5 })).toEqual({ lastId: 5 })
    expect(parseWufooCursor({ lastId: 'x' })).toBeNull()
  })
  it('baseline reads the newest entry id and fires nothing; an empty form baselines at 0', async () => {
    const calls = mock(() => json({ Entries: [entry(42)] }))
    expect(await provider.poll(ctx({ apiKey: 'wf_secret' }), config, null)).toEqual({ events: [], nextCursor: { lastId: 42 } })
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://acme.wufoo.com/api/v3/forms/z1x2y3/entries.json')
    expect(url.searchParams.get('pageSize')).toBe('1')
    expect(url.searchParams.get('sortDirection')).toBe('DESC')
    expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from('wf_secret:footastic').toString('base64')}`)
    expect(calls[0].url).not.toContain('wf_secret')
    mock(() => json({ Entries: [] }))
    expect(await provider.poll(ctx({ apiKey: 'k' }), config, null)).toEqual({ events: [], nextCursor: { lastId: 0 } })
  })
  it('filters by entry id, delivers once, resumes after the last id, caps a burst at 25', async () => {
    const calls = mock(() => json({ Entries: [entry(11), entry(12)] }))
    const first = await provider.poll(ctx({ apiKey: 'k' }), config, { lastId: 10 })
    expect(new URL(calls[0].url).searchParams.get('Filter1')).toBe('EntryId Is_greater_than 10')
    expect(first.events.map(e => e.id)).toEqual(['11', '12'])
    expect(first.nextCursor).toEqual({ lastId: 12 })
    mock(() => json({ Entries: Array.from({ length: 30 }, (_, i) => entry(100 + i)) }))
    const burst = await provider.poll(ctx({ apiKey: 'k' }), config, { lastId: 99 })
    expect(burst.events).toHaveLength(25)
    expect(burst.nextCursor).toEqual({ lastId: 124 })
  })
  it('subdomain falls back to the credential; bad settings are permanent errors; failures classified', async () => {
    const calls = mock(() => json({ Entries: [] }))
    await provider.poll(ctx({ apiKey: 'k', subdomain: 'beta' }), { formHash: 'z1x2y3' }, { lastId: 1 })
    expect(calls[0].url.startsWith('https://beta.wufoo.com/')).toBe(true)
    await expect(provider.poll(ctx({ apiKey: 'k' }), { formHash: 'z1x2y3' }, null)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({ apiKey: 'k', subdomain: 'acme' }), {}, null)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({}), config, null)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 404))
    await expect(provider.poll(ctx({ apiKey: 'k' }), config, { lastId: 1 })).rejects.toMatchObject({ kind: 'permanent', message: expect.stringContaining('not found') })
    await failures(() => provider.poll(ctx({ apiKey: 'k' }), config, { lastId: 1 }))
  })
})

describe('Eventbrite', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.eventbrite!
  const config = { eventId: '123456789' }
  const att = (id: string, created: string, extra: Record<string, unknown> = {}) => ({ id, order_id: 'o1', event_id: '123456789', status: 'Attending', ticket_class_name: 'General', created, profile: { email: 'e@x.test', name: 'Ada L', first_name: 'Ada', last_name: 'L' }, ...extra })
  it('delivers attendees created since the cursor once, skipping cancelled and refunded', () => {
    const events = parseEventbriteAttendees({ attendees: [att('3', '2026-12-19T11:00:00Z'), att('2', '2026-12-19T10:30:00Z'), att('1', '2026-12-19T09:00:00Z'), att('4', '2026-12-19T11:10:00Z', { cancelled: true }), att('5', '2026-12-19T11:20:00Z', { refunded: true })] }, cur)
    expect(events.map(e => e.id)).toEqual(['2', '3'])
    expect(events[0].payload).toMatchObject({ id: '2', orderId: 'o1', eventId: '123456789', status: 'Attending', ticketClass: 'General', email: 'e@x.test', name: 'Ada L', createdAt: '2026-12-19T10:30:00Z' })
    for (const body of [{}, null, 'x', { attendees: 'x' }]) expect(parseEventbriteAttendees(body, { since: 0, seen: [] })).toEqual([])
  })
  it('needs an event id; baselines with no call; asks changed_since a minute back; token in header only', async () => {
    const calls = mock(() => json({ attendees: [], pagination: { has_more_items: false } }))
    await expect(provider.poll(ctx({ apiKey: 'eb_secret' }), {}, null)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({}), config, null)).rejects.toMatchObject({ kind: 'auth' })
    expect((await provider.poll(ctx({ apiKey: 'eb_secret' }), config, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(ctx({ apiKey: 'eb_secret' }), config, cur)
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://www.eventbriteapi.com/v3/events/123456789/attendees/')
    expect(url.searchParams.get('changed_since')).toBe('2026-12-19T09:59:00Z')
    expect(calls[0].headers.Authorization).toBe('Bearer eb_secret')
    expect(calls[0].url).not.toContain('eb_secret')
  })
  it('follows the continuation token and classifies failures', async () => {
    let n = 0
    const calls = mock(() => json(n++ === 0 ? { attendees: [att('a', '2026-12-19T10:10:00Z')], pagination: { has_more_items: true, continuation: 'CONT' } } : { attendees: [att('b', '2026-12-19T10:20:00Z')], pagination: { has_more_items: false } }))
    const result = await provider.poll(ctx({ apiKey: 'k' }), config, cur)
    expect(new URL(calls[1].url).searchParams.get('continuation')).toBe('CONT')
    expect(result.events.map(e => e.id)).toEqual(['a', 'b'])
    mock(() => json({}, 404))
    await expect(provider.poll(ctx({ apiKey: 'k' }), config, cur)).rejects.toMatchObject({ kind: 'permanent', message: expect.stringContaining('not found') })
    await failures(() => provider.poll(ctx({ apiKey: 'k' }), config, cur))
  })
})
