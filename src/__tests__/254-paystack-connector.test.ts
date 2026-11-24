import { afterEach, describe, expect, it } from 'bun:test'
import paystackConnector from '@/services/connectors/paystack'

const originalFetch = globalThis.fetch

afterEach(() => { globalThis.fetch = originalFetch })

function stubPaystack(response = { status: true, data: { id: 123, status: 'pending' } }) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

describe('Paystack initiate_refund contract', () => {
  it('sends provider-supported notes and a unique refund reference', async () => {
    const calls = stubPaystack()
    const result = await paystackConnector.operations.initiate_refund.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      {
        reference: 'transaction-reference',
        amount: 2500,
        customer_note: 'Customer requested refund',
        merchant_note: 'Order cancelled',
        refund_reference: 'refund_20261124_01',
      },
    )
    expect(result.error).toBeUndefined()
    const body = JSON.parse(String(calls[0]?.init?.body))
    expect(calls[0]?.url).toBe('https://api.paystack.co/refund')
    expect(body).toEqual({
      transaction: 'transaction-reference',
      amount: 2500,
      customer_note: 'Customer requested refund',
      merchant_note: 'Order cancelled',
      reference: 'refund_20261124_01',
    })
  })

  it('keeps the legacy note input as a customer_note alias', async () => {
    const calls = stubPaystack()
    await paystackConnector.operations.initiate_refund.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      { reference: 'transaction-reference', note: 'Legacy note' },
    )
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      transaction: 'transaction-reference',
      customer_note: 'Legacy note',
    })
  })

  it('rejects zero, negative, fractional, and unsafe refund amounts before calling Paystack', async () => {
    for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      let called = false
      globalThis.fetch = (async () => {
        called = true
        return new Response('{}', { status: 200 })
      }) as unknown as typeof fetch
      const result = await paystackConnector.operations.initiate_refund.execute(
        { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
        { reference: 'transaction-reference', amount },
      )
      expect(result.error).toBe('amount must be a positive safe integer in the currency minor unit')
      expect(called).toBe(false)
    }
  })

  it('rejects malformed refund references before calling Paystack', async () => {
    let called = false
    globalThis.fetch = (async () => {
      called = true
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const result = await paystackConnector.operations.initiate_refund.execute(
      { auth: { type: 'api_key', apiKey: 'sk_test_example' }, env: {} },
      { reference: 'transaction-reference', refund_reference: 'bad reference!' },
    )
    expect(result.error).toBe('refund_reference must be 8-64 characters using letters, digits, underscores, or hyphens')
    expect(called).toBe(false)
  })
})
