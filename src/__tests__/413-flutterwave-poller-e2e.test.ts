import { afterEach, describe, expect, it } from 'bun:test'
import { jsonResponse, startPollerE2E } from './helpers/poller-e2e'

const NOW = '2026-12-19T12:00:00.000Z'
let run: ReturnType<typeof startPollerE2E> | null = null
afterEach(() => { run?.done(); run = null })

describe('Flutterwave trigger, through the real poller', () => {
  it('an API-key-only connection starts one run per new successful payment, then none on the next poll', async () => {
    run = startPollerE2E({
      integration: 'flutterwave', event: 'new_transaction', cursor: { since: Date.parse('2026-12-19T10:00:00Z'), seen: [] }, now: NOW,
      credential: { authType: 'api_key', data: { api_key: 'FLWSECK-live-secret' } },
      respond: () => jsonResponse({ status: 'success', data: [
        { id: 7001, tx_ref: 'ref-1', flw_ref: 'FLW-1', status: 'successful', amount: 5000, currency: 'NGN', payment_type: 'card', created_at: '2026-12-19T11:00:00.000Z', customer: { email: 'ada@x.test', name: 'Ada' } },
        { id: 7002, status: 'failed', amount: 100, currency: 'NGN', created_at: '2026-12-19T11:10:00.000Z', customer: {} },
        { id: 6999, status: 'successful', amount: 1, currency: 'NGN', created_at: '2026-12-18T09:00:00.000Z', customer: {} },
      ] }),
    })
    await run.poll()
    expect(run.requests[0].url.startsWith('https://api.flutterwave.com/v3/transactions?')).toBe(true)
    expect(run.requests[0].headers.authorization).toBe('Bearer FLWSECK-live-secret')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'flutterwave', eventId: '7001', data: { amount: 5000, currency: 'NGN', email: 'ada@x.test' } } })
    expect(JSON.stringify(run.started)).not.toContain('FLWSECK')
    expect(run.trigger().enabled).toBe(true)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('a rejected secret key switches the trigger off', async () => {
    run = startPollerE2E({
      integration: 'flutterwave', event: 'new_transaction', cursor: { since: Date.parse('2026-12-19T10:00:00Z'), seen: [] }, now: NOW,
      credential: { authType: 'api_key', data: { api_key: 'bad' } },
      respond: () => jsonResponse({ status: 'error', message: 'Invalid authorization key' }, 401),
    })
    await run.poll()
    expect(run.started).toHaveLength(0)
    expect(run.trigger().enabled).toBe(false)
  })
})
