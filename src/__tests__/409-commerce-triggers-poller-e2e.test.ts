import { afterEach, describe, expect, it } from 'bun:test'
import { jsonResponse, startPollerE2E } from './helpers/poller-e2e'

// Each test runs ONE real trigger through the real poller: baseline poll, then a new item, then the same item again.
const NOW = '2026-12-19T12:00:00.000Z'
const SINCE = Date.parse('2026-12-19T10:00:00Z')
let run: ReturnType<typeof startPollerE2E> | null = null
afterEach(() => { run?.done(); run = null })
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000)

describe('commerce and form triggers, through the real poller', () => {
  it('Square: one run per completed payment, the key stays out of the run, and the next poll adds nothing', async () => {
    run = startPollerE2E({
      integration: 'square', event: 'new_transaction', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { access_token: 'sq_secret_token', expires_at: Date.parse(NOW) + 3_600_000 } },
      respond: () => jsonResponse({ payments: [{ id: 'PAY1', status: 'COMPLETED', created_at: '2026-12-19T11:00:00Z', amount_money: { amount: 2500, currency: 'USD' }, buyer_email_address: 'b@x.test' }] }),
    })
    await run.poll()
    expect(run.requests[0].url).toContain('https://connect.squareup.com/v2/payments')
    expect(run.requests[0].headers.authorization).toBe('Bearer sq_secret_token')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggeredBy: 'event', triggerData: { integration: 'square', eventId: 'PAY1', data: { amountDecimal: '25.00', currency: 'USD', buyerEmail: 'b@x.test' } } })
    expect(JSON.stringify(run.started)).not.toContain('sq_secret_token')
    expect(run.trigger().enabled).toBe(true)
    await run.poll()
    expect(run.requests).toHaveLength(2)
    expect(run.started).toHaveLength(1)
  })

  it('Razorpay: key id and secret from an API-key connection, one run per captured payment', async () => {
    run = startPollerE2E({
      integration: 'razorpay', event: 'new_transaction', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'api_key', data: { api_key: 'rzp_live_id', password: 'rzp_secret_value' } },
      respond: () => jsonResponse({ items: [{ id: 'pay_1', status: 'captured', created_at: sec('2026-12-19T11:00:00Z'), amount: 49900, currency: 'INR', email: 'r@x.test' }] }),
    })
    await run.poll()
    expect(run.requests[0].headers.authorization).toBe(`Basic ${Buffer.from('rzp_live_id:rzp_secret_value').toString('base64')}`)
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { eventId: 'pay_1', data: { amountDecimal: '499.00', currency: 'INR' } } })
    expect(JSON.stringify(run.started)).not.toContain('rzp_secret_value')
    expect(run.trigger().enabled).toBe(true)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('Chargebee: a key-only (username) connection with the site from its base URL, one run per subscription', async () => {
    run = startPollerE2E({
      integration: 'chargebee', event: 'new_subscription', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'api_key', data: { username: 'cb_secret_key', baseUrl: 'https://acme.chargebee.com/api/v2' } },
      respond: () => jsonResponse({ list: [{ subscription: { id: 'sub_1', status: 'active', customer_id: 'c1', plan_id: 'pro', currency_code: 'USD', created_at: sec('2026-12-19T11:00:00Z') }, customer: { email: 'c@x.test', first_name: 'Ada', last_name: 'L' } }] }),
    })
    await run.poll()
    expect(run.requests[0].url).toContain('https://acme.chargebee.com/api/v2/subscriptions')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { eventId: 'sub_1', data: { customerEmail: 'c@x.test', planId: 'pro' } } })
    expect(JSON.stringify(run.started)).not.toContain('cb_secret_key')
    expect(run.trigger().enabled).toBe(true)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('Wufoo: baseline remembers the newest entry, then only newer entries start runs', async () => {
    let phase: 'baseline' | 'live' = 'baseline'
    run = startPollerE2E({
      integration: 'wufoo', event: 'new_response', config: { formHash: 'z1x2y3', subdomain: 'acme' }, cursor: null, now: NOW,
      credential: { authType: 'api_key', data: { api_key: 'wf_secret_key' } },
      respond: () => jsonResponse(phase === 'baseline' ? { Entries: [{ EntryId: '40', Field1: 'old' }] } : { Entries: [{ EntryId: '41', Field1: 'Ada', Field3: 'ada@x.test', DateCreated: '2026-12-19 11:00:00', CreatedBy: 'public' }] }),
    })
    await run.poll()
    expect(run.started).toHaveLength(0)
    expect(run.trigger().cursor).toEqual({ lastId: 40 })
    phase = 'live'
    await run.poll()
    expect(run.requests[1].url).toContain('Filter1=EntryId+Is_greater_than+40')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { eventId: '41', data: { fields: { Field1: 'Ada', Field3: 'ada@x.test' } } } })
    expect(JSON.stringify(run.started)).not.toContain('wf_secret_key')
    expect(run.trigger().cursor).toEqual({ lastId: 41 })
  })

  it('Eventbrite: a token connection and event id start one run per attendee, none for a cancelled one', async () => {
    run = startPollerE2E({
      integration: 'eventbrite', event: 'new_attendee', config: { eventId: '123456789' }, cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'api_key', data: { api_key: 'eb_secret_token' } },
      respond: () => jsonResponse({ attendees: [{ id: 'a1', order_id: 'o1', status: 'Attending', created: '2026-12-19T11:00:00Z', profile: { email: 'e@x.test', name: 'Ada L' } }, { id: 'a2', cancelled: true, created: '2026-12-19T11:05:00Z' }], pagination: { has_more_items: false } }),
    })
    await run.poll()
    expect(run.requests[0].url).toContain('/v3/events/123456789/attendees/')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { eventId: 'a1', data: { email: 'e@x.test', name: 'Ada L' } } })
    expect(JSON.stringify(run.started)).not.toContain('eb_secret_token')
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('a bad key switches the trigger off with a plain reason and starts nothing', async () => {
    run = startPollerE2E({
      integration: 'eventbrite', event: 'new_attendee', config: { eventId: '123456789' }, cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'api_key', data: { api_key: 'revoked' } },
      respond: () => jsonResponse({ error: 'INVALID_AUTH' }, 401),
    })
    await run.poll()
    expect(run.started).toHaveLength(0)
    expect(run.trigger().enabled).toBe(false)
    expect(String(run.trigger().last_error)).not.toContain('revoked')
  })
})
