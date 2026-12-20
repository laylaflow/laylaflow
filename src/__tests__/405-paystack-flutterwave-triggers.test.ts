import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { parsePaystackTransactions } from '@/services/event-triggers/providers/paystack'
import { parseFlutterwaveTransactions } from '@/services/event-triggers/providers/flutterwave'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const NOW = T('2026-12-19T12:00:00Z')
const SINCE = T('2026-12-19T10:00:00Z')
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

describe('registration', () => {
  it('both are registered and in the picker', () => {
    for (const id of ['paystack', 'flutterwave'] as const) {
      expect(EVENT_TRIGGER_PROVIDERS[id]).toBeDefined()
      expect(INTEGRATION_EVENTS[id]).toBe('new_transaction')
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id)).toBe(true)
    }
  })
})

describe('Paystack', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.paystack!
  const tx = (id: number, paid: string, extra: Record<string, unknown> = {}) => ({ id, reference: `ref-${id}`, amount: 550000, currency: 'NGN', status: 'success', channel: 'card', paid_at: paid, customer: { email: 'a@x.test', customer_code: 'CUS_1' }, metadata: { order: 7 }, ...extra })

  it('delivers successful payments paid since the cursor, once, oldest first, with kobo and naira amounts', () => {
    const events = parsePaystackTransactions({ data: [tx(3, '2026-12-19T11:00:00.000Z'), tx(2, '2026-12-19T10:30:00.000Z'), tx(1, '2026-12-19T09:00:00.000Z'), tx(4, '2026-12-19T11:30:00.000Z', { status: 'failed' }), tx(5, '2026-12-19T10:00:00.000Z')] }, { since: SINCE, seen: ['5'] })
    expect(events.map(e => e.id)).toEqual(['2', '3'])
    expect(events[0].payload).toMatchObject({ id: '2', reference: 'ref-2', amount: 550000, amountDecimal: '5500.00', currency: 'NGN', channel: 'card', email: 'a@x.test', customerCode: 'CUS_1', metadata: { order: 7 } })
  })

  it('tolerates malformed bodies and rows', () => {
    for (const body of [{}, null, 'x', { data: 'x' }, { data: [null, {}, { status: 'success' }] }]) expect(parsePaystackTransactions(body, { since: 0, seen: [] })).toEqual([])
  })

  it('baselines with no call, then looks back a day, sends the key as a header only, and pages', async () => {
    const calls = mock(() => json({ data: [] }))
    expect((await provider.poll(ctx({ apiKey: 'sk_secret' }), {}, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(ctx({ apiKey: 'sk_secret' }), {}, { since: SINCE, seen: [] })
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://api.paystack.co/transaction')
    expect(url.searchParams.get('status')).toBe('success')
    expect(url.searchParams.get('from')).toBe('2026-12-18T10:00:00.000Z')
    expect(calls[0].headers.Authorization).toBe('Bearer sk_secret')
    expect(calls[0].url).not.toContain('sk_secret')

    const full = Array.from({ length: 100 }, (_, i) => tx(1000 + i, '2026-12-19T11:00:00.000Z'))
    let page = 0
    const paged = mock(() => json({ data: ++page === 1 ? full : [tx(1, '2026-12-19T10:30:00.000Z')] }))
    const result = await provider.poll(ctx({ apiKey: 'sk' }), {}, { since: SINCE, seen: [] })
    expect(paged).toHaveLength(2)
    expect(new URL(paged[1].url).searchParams.get('page')).toBe('2')
    expect(result.events.length).toBeGreaterThan(0)
  })

  it('classifies failures', async () => {
    await expect(provider.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({ status: false }, 401))
    await expect(provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 429))
    await expect(provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({}, 502))
    await expect(provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'server' })
  })
})

describe('Flutterwave', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.flutterwave!
  const tx = (id: number, created: string, extra: Record<string, unknown> = {}) => ({ id, tx_ref: `tx-${id}`, flw_ref: `FLW-${id}`, amount: 5000, currency: 'NGN', status: 'successful', payment_type: 'card', created_at: created, customer: { email: 'b@x.test', name: 'Ada', phone_number: '0801' }, ...extra })

  it('delivers successful payments created since the cursor, once, oldest first', () => {
    const events = parseFlutterwaveTransactions({ data: [tx(3, '2026-12-19T11:00:00.000Z'), tx(2, '2026-12-19T10:30:00.000Z'), tx(1, '2026-12-19T09:00:00.000Z'), tx(4, '2026-12-19T11:30:00.000Z', { status: 'failed' }), tx(5, '2026-12-19T10:00:00.000Z')] }, { since: SINCE, seen: ['5'] })
    expect(events.map(e => e.id)).toEqual(['2', '3'])
    expect(events[0].payload).toMatchObject({ id: '2', reference: 'tx-2', flwRef: 'FLW-2', amount: 5000, currency: 'NGN', paymentType: 'card', email: 'b@x.test', name: 'Ada', phone: '0801' })
  })

  it('tolerates malformed bodies', () => {
    for (const body of [{}, null, 'x', { data: 'x' }, { data: [null, {}] }]) expect(parseFlutterwaveTransactions(body, { since: 0, seen: [] })).toEqual([])
  })

  it('baselines with no call, then queries yesterday to today, key in header only', async () => {
    const calls = mock(() => json({ status: 'success', data: [] }))
    expect((await provider.poll(ctx({ apiKey: 'FLWSECK_secret' }), {}, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
    await provider.poll(ctx({ apiKey: 'FLWSECK_secret' }), {}, { since: SINCE, seen: [] })
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://api.flutterwave.com/v3/transactions')
    expect(url.searchParams.get('status')).toBe('successful')
    expect(url.searchParams.get('from')).toBe('2026-12-18')
    expect(url.searchParams.get('to')).toBe('2026-12-19')
    expect(calls[0].headers.Authorization).toBe('Bearer FLWSECK_secret')
    expect(calls[0].url).not.toContain('FLWSECK_secret')
  })

  it('fires for a new payment end to end and not again on the next poll', async () => {
    mock(() => json({ data: [tx(9, '2026-12-19T11:00:00.000Z')] }))
    const first = await provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })
    expect(first.events.map(e => e.id)).toEqual(['9'])
    const second = await provider.poll(ctx({ apiKey: 'k' }), {}, first.nextCursor)
    expect(second.events).toEqual([])
  })

  it('classifies failures', async () => {
    await expect(provider.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 401))
    await expect(provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 429))
    await expect(provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({}, 500))
    await expect(provider.poll(ctx({ apiKey: 'k' }), {}, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'server' })
  })
})
