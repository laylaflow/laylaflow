import { afterEach, describe, expect, it } from 'bun:test'
import attentiveConnector from '@/services/connectors/attentive'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
const ctx: ConnectorContext = {
  auth: { type: 'api_key', apiKey: 'attentive-api-token' } as ConnectorContext['auth'],
  env: {},
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Attentive phone and event timestamp validation', () => {
  it('accepts valid E.164 phone numbers for subscriber upserts', async () => {
    let body: Record<string, unknown> = {}
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await attentiveConnector.operations.upsert_subscriber.execute(ctx, {
      phone: '+15551234567',
      subscriptions: [{ signUpSourceId: 'source-1', channel: 'TEXT' }],
    })

    expect(result.error).toBeUndefined()
    expect((body.identifiers as Record<string, unknown>).phone).toBe('+15551234567')
  })

  it('rejects malformed phone numbers in subscription lookup before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await attentiveConnector.operations.get_subscriptions.execute(ctx, { phone: '5551234567' })

    expect(result.error).toMatch(/E.164/)
    expect(called).toBe(false)
  })

  it('accepts RFC 3339 UTC timestamps for custom events', async () => {
    let body: Record<string, unknown> = {}
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ accepted: true }), { status: 202 })
    }) as unknown as typeof fetch

    const occurredAt = '2026-11-21T14:30:00Z'
    const result = await attentiveConnector.operations.send_event.execute(ctx, {
      type: 'checkout_completed',
      user: { email: 'ada@example.com' },
      occurred_at: occurredAt,
    })

    expect(result.error).toBeUndefined()
    expect(body.occurredAt).toBe(occurredAt)
  })

  it('rejects timestamps without an explicit timezone offset', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const result = await attentiveConnector.operations.send_event.execute(ctx, {
      type: 'checkout_completed',
      user: { email: 'ada@example.com' },
      occurred_at: '2026-11-21T14:30:00',
    })

    expect(result.error).toMatch(/RFC 3339 timestamp/)
    expect(called).toBe(false)
  })
})
