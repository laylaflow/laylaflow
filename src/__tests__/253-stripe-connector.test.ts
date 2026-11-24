import { afterEach, describe, expect, it } from 'bun:test'
import stripeConnector from '@/services/connectors/stripe'

const originalFetch = globalThis.fetch

afterEach(() => { globalThis.fetch = originalFetch })

function stubStripe(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  }) as unknown as typeof fetch
  return calls
}

describe('Stripe legacy create_charge contract', () => {
  it('requires a customer or source before making a provider request', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const result = await stripeConnector.operations.create_charge.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      { amount: 1099, currency: 'usd' },
    )
    expect(result.error).toBe('customer_id or source is required to charge a payment method')
    expect(called).toBe(false)
  })

  it('sends the supplied source token with a valid minor-unit amount', async () => {
    const calls = stubStripe(() => new Response(JSON.stringify({ id: 'ch_test', status: 'succeeded' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }))
    const result = await stripeConnector.operations.create_charge.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      { amount: 1099, currency: 'USD', source: 'tok_visa' },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ chargeId: 'ch_test', status: 'succeeded' })
    expect(calls[0]?.url).toBe('https://api.stripe.com/v1/charges')
    const body = new URLSearchParams(String(calls[0]?.init?.body))
    expect(body.get('amount')).toBe('1099')
    expect(body.get('currency')).toBe('usd')
    expect(body.get('source')).toBe('tok_visa')
  })

  it('rejects non-integer or non-positive amounts', async () => {
    const result = await stripeConnector.operations.create_charge.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      { amount: 10.5, currency: 'usd', source: 'tok_visa' },
    )
    expect(result.error).toBe('amount must be a positive integer in the currency minor unit')
  })

  it('rejects invalid PaymentIntent amounts before calling Stripe', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const result = await stripeConnector.operations.create_payment_intent.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      { amount: -10, currency: 'usd' },
    )
    expect(result.error).toBe('amount must be a positive integer in the currency minor unit')
    expect(called).toBe(false)
  })
})
