import { afterEach, describe, expect, it } from 'bun:test'
import razorpayConnector from '@/services/connectors/razorpay'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const ctx = { auth: { type: 'api_key' as const, apiKey: 'rzp_test_key', password: 'test_secret' }, env: {} }

function stubRazorpay() {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ id: 'rfnd_test', amount: 1000, status: 'processed' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return calls
}

describe('Razorpay payment amount contracts', () => {
  it('allows a full refund when amount is omitted', async () => {
    const calls = stubRazorpay()
    const result = await razorpayConnector.operations.refund_payment.execute(ctx, { payment_id: 'pay_test123' })
    expect(result.error).toBeUndefined()
    expect(calls[0]?.url).toBe('https://api.razorpay.com/v1/payments/pay_test123/refund')
    expect(calls[0]?.init?.body).toBe('')
  })

  it('sends a valid partial refund amount', async () => {
    const calls = stubRazorpay()
    await razorpayConnector.operations.refund_payment.execute(ctx, { payment_id: 'pay_test123', amount: 2500 })
    expect(new URLSearchParams(String(calls[0]?.init?.body)).get('amount')).toBe('2500')
  })

  it('rejects invalid refund amounts before calling Razorpay', async () => {
    for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      let called = false
      globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
      const result = await razorpayConnector.operations.refund_payment.execute(ctx, { payment_id: 'pay_test123', amount })
      expect(result.error).toBe('amount must be a positive safe integer in the currency minor unit')
      expect(called).toBe(false)
    }
  })

  it('rejects fractional order amounts before calling Razorpay', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const result = await razorpayConnector.operations.create_order.execute(ctx, { amount: 10.5 })
    expect(result.error).toBe('amount must be a positive safe integer in the currency minor unit')
    expect(called).toBe(false)
  })

  it('rejects fractional capture amounts before calling Razorpay', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const result = await razorpayConnector.operations.capture_payment.execute(ctx, { payment_id: 'pay_test123', amount: 10.5 })
    expect(result.error).toBe('amount must be a positive safe integer in the currency minor unit')
    expect(called).toBe(false)
  })
})
