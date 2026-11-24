import { afterEach, describe, expect, it } from 'bun:test'
import flutterwaveConnector from '@/services/connectors/flutterwave'

const originalFetch = globalThis.fetch

afterEach(() => { globalThis.fetch = originalFetch })

describe('Flutterwave initiate_refund contract', () => {
  it('sends a valid partial refund amount and comments', async () => {
    let request: { url: string; init?: RequestInit } | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      request = { url: String(input), init }
      return new Response(JSON.stringify({ status: 'success', data: { id: 99, status: 'completed' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const result = await flutterwaveConnector.operations.initiate_refund.execute(
      { auth: { type: 'api_key', apiKey: 'FLWSECK_TEST-example' }, env: {} },
      { transaction_id: '12345', amount: 2500, comments: 'Customer refund' },
    )
    expect(result.error).toBeUndefined()
    expect(request?.url).toBe('https://api.flutterwave.com/v3/transactions/12345/refund')
    expect(JSON.parse(String(request?.init?.body))).toEqual({ amount: 2500, comments: 'Customer refund' })
  })

  it('rejects zero, negative, fractional, and out-of-range amounts before calling Flutterwave', async () => {
    for (const amount of [0, -1, 1.5, 2_147_483_648]) {
      let called = false
      globalThis.fetch = (async () => {
        called = true
        return new Response('{}', { status: 200 })
      }) as unknown as typeof fetch
      const result = await flutterwaveConnector.operations.initiate_refund.execute(
        { auth: { type: 'api_key', apiKey: 'FLWSECK_TEST-example' }, env: {} },
        { transaction_id: '12345', amount },
      )
      expect(result.error).toBe('amount must be a positive 32-bit integer in the currency minor unit')
      expect(called).toBe(false)
    }
  })

  it('allows an omitted amount to mean a full refund', async () => {
    let requestBody: unknown
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ status: 'success', data: { id: 99 } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    await flutterwaveConnector.operations.initiate_refund.execute(
      { auth: { type: 'api_key', apiKey: 'FLWSECK_TEST-example' }, env: {} },
      { transaction_id: '12345' },
    )
    expect(requestBody).toEqual({})
  })
})
