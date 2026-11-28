/**
 * Paystack, Flutterwave, and M-Pesa workflow connectors — real-world
 * coverage for the African payment templates (#46, #49, #50, #52, #55,
 * #111, etc.) in the 150-template library.
 *
 * Confirms for each connector:
 *   - Registered in the runtime connector registry.
 *   - Listed in the connector-sdk manifest with the right auth types.
 *   - Listed in the automation-hub-page legacy catalog.
 *   - Each operation hits the right API endpoint with the right auth
 *     header (Bearer for Paystack/Flutterwave; OAuth2 access token for
 *     M-Pesa Daraja).
 *   - Missing credentials produce the right error without hitting the
 *     network.
 *   - Write operations (refund, create_customer, reverse_transaction,
 *     stk_push) send the right HTTP method and body shape.
 *   - M-Pesa OAuth2 access-token exchange works with both
 *     api_key "consumerKey:consumerSecret" and basic_auth credentials.
 *   - testConnection returns true on 200 and false on 401/missing
 *     credentials.
 *
 * No real API call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import paystackConnector from '@/services/connectors/paystack'
import flutterwaveConnector from '@/services/connectors/flutterwave'
import mpesaConnector from '@/services/connectors/mpesa'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const h = init.headers as Record<string, string>
      for (const [k, v] of Object.entries(h)) headers[k] = String(v)
    }
    const call: Call = {
      url: String(input),
      method: String(init?.method ?? 'GET'),
      headers,
      body: init?.body ? String(init.body) : undefined,
    }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

function ctx(auth: Record<string, unknown> = {}): ConnectorContext {
  return { auth: { type: 'api_key', ...auth } } as ConnectorContext
}

// ─── Paystack ───────────────────────────────────────────────────────────

describe('paystack connector registration', () => {
  it('is registered under the key paystack', () => {
    const c = listConnectors().find(c => c.key === 'paystack')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Paystack')
  })

  it('exposes the 6 operations the templates need', () => {
    expect(listOperations('paystack').sort()).toEqual(['create_customer', 'get_customer', 'initiate_refund', 'list_banks', 'list_transactions', 'verify_transaction'].sort())
  })

  it('connector-sdk manifest lists paystack with api_key auth', () => {
    const m = loadIntegrationManifest('paystack')
    expect(m).toBeDefined()
    expect(m?.authTypes).toContain('api_key')
    expect(m?.operations.length).toBe(6)
  })

  it('automation hub legacy catalog includes paystack', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'paystack',\s*name:'Paystack',\s*category:'Payments'/)
  })
})

describe('paystack connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('verify_transaction sends a GET to /transaction/verify/<ref> with the Bearer token header', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { status: true, data: { reference: 'TX1', status: 'success', amount: 50000 } } } })
    const result = await paystackConnector.operations.verify_transaction.execute(
      ctx({ apiKey: 'sk_test_xxx' }),
      { reference: 'TX1' },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ reference: 'TX1', status: 'success', amount: 50000 })
    expect(captured[0]?.method).toBe('GET')
    expect(captured[0]?.url).toBe('https://api.paystack.co/transaction/verify/TX1')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer sk_test_xxx')
  })

  it('list_transactions clamps the page size to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [] } } })
    await paystackConnector.operations.list_transactions.execute(
      ctx({ apiKey: 'sk_test_xxx' }),
      { perPage: 5000, status: 'success' },
    )
    expect(captured[0]?.url).toContain('perPage=100')
    expect(captured[0]?.url).toContain('status=success')
  })

  it('list_transactions falls back to 25 for junk input', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [] } } })
    await paystackConnector.operations.list_transactions.execute(
      ctx({ apiKey: 'sk_test_xxx' }),
      { perPage: 'not-a-number' },
    )
    expect(captured[0]?.url).toContain('perPage=25')
  })

  it('initiate_refund sends a POST to /refund with the transaction reference in the body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { status: true, data: { id: 'r1', status: 'pending' } } } })
    const result = await paystackConnector.operations.initiate_refund.execute(
      ctx({ apiKey: 'sk_test_xxx' }),
      { reference: 'TX1', amount: 5000, note: 'customer request' },
    )
    expect(result.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://api.paystack.co/refund')
    expect(captured[0]?.body).toContain('"transaction":"TX1"')
    expect(captured[0]?.body).toContain('"amount":5000')
    expect(captured[0]?.body).toContain('"customer_note":"customer request"')
  })

  it('create_customer sends a POST to /customer with email and optional fields', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { status: true, data: { customer_code: 'CUX1' } } } })
    const result = await paystackConnector.operations.create_customer.execute(
      ctx({ apiKey: 'sk_test_xxx' }),
      { email: 'ana@x.com', first_name: 'Ana', last_name: 'Lo', phone: '+2348123456789' },
    )
    expect(result.error).toBeUndefined()
    expect(captured[0]?.body).toContain('"email":"ana@x.com"')
    expect(captured[0]?.body).toContain('"first_name":"Ana"')
  })

  it('list_banks sends a GET to /bank with the country filter', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [{ name: 'GTBank', code: '058' }] } } })
    const result = await paystackConnector.operations.list_banks.execute(
      ctx({ apiKey: 'sk_test_xxx' }),
      { country: 'nigeria' },
    )
    expect(result.error).toBeUndefined()
    expect(captured[0]?.url).toContain('country=nigeria')
    expect((result.data as Record<string, unknown>).banks).toEqual([{ name: 'GTBank', code: '058' }])
  })

  it('rejects when the secret key is missing', async () => {
    const r = await paystackConnector.operations.verify_transaction.execute(ctx(), { reference: 'TX1' })
    expect(r.error).toBe('Paystack secret key is required')
  })

  it('surfaces a Paystack API error with the upstream message', async () => {
    stubFetch(() => ({ status: 400, json: { status: false, message: 'Invalid reference' } }))
    const r = await paystackConnector.operations.verify_transaction.execute(ctx({ apiKey: 'sk_test_xxx' }), { reference: 'BAD' })
    expect(r.error).toBe('Invalid reference')
  })

  it('testConnection returns true on 200 and false on 401', async () => {
    stubFetch(() => ({ status: 200, json: { data: [] } }))
    const ok = await paystackConnector.testConnection!(ctx({ apiKey: 'sk_test_xxx' }))
    expect(ok).toBe(true)
    stubFetch(() => ({ status: 401, json: { message: 'Invalid key' } }))
    const bad = await paystackConnector.testConnection!(ctx({ apiKey: 'sk_test_bad' }))
    expect(bad).toBe(false)
  })

  it('testConnection returns false without making the request when the key is missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const ok = await paystackConnector.testConnection!(ctx({}))
    expect(ok).toBe(false)
    expect(called).toBe(false)
  })
})

// ─── Flutterwave ────────────────────────────────────────────────────────

describe('flutterwave connector registration', () => {
  it('is registered under the key flutterwave', () => {
    const c = listConnectors().find(c => c.key === 'flutterwave')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Flutterwave')
  })

  it('exposes the 6 operations the templates need', () => {
    expect(listOperations('flutterwave').sort()).toEqual(['create_customer', 'get_balance', 'get_customer', 'initiate_refund', 'list_transactions', 'verify_transaction'].sort())
  })

  it('connector-sdk manifest lists flutterwave with api_key auth', () => {
    const m = loadIntegrationManifest('flutterwave')
    expect(m).toBeDefined()
    expect(m?.authTypes).toContain('api_key')
    expect(m?.operations.length).toBe(6)
  })

  it('automation hub legacy catalog includes flutterwave', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'flutterwave',\s*name:'Flutterwave',\s*category:'Payments'/)
  })
})

describe('flutterwave connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('verify_transaction sends a GET to /transactions/<id>/verify with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { status: 'success', data: { id: 1234, status: 'successful', amount: 5000, currency: 'NGN' } } } })
    const r = await flutterwaveConnector.operations.verify_transaction.execute(ctx({ apiKey: 'FLW-xxx' }), { transaction_id: '1234' })
    expect(r.error).toBeUndefined()
    expect(r.data).toEqual({ id: 1234, status: 'successful', amount: 5000, currency: 'NGN' })
    expect(captured[0]?.url).toBe('https://api.flutterwave.com/v3/transactions/1234/verify')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer FLW-xxx')
  })

  it('list_transactions clamps the page size to 100 and forwards status', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { data: [] } } })
    await flutterwaveConnector.operations.list_transactions.execute(ctx({ apiKey: 'FLW-xxx' }), { perPage: 99999, status: 'successful' })
    expect(captured[0]?.url).toContain('per_page=100')
    expect(captured[0]?.url).toContain('status=successful')
  })

  it('initiate_refund sends a POST to /transactions/<id>/refund with the right body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { status: 'success', data: { id: 99, status: 'completed' } } } })
    const r = await flutterwaveConnector.operations.initiate_refund.execute(ctx({ apiKey: 'FLW-xxx' }), { transaction_id: '99', amount: 5000, comments: 'customer request' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://api.flutterwave.com/v3/transactions/99/refund')
    expect(captured[0]?.body).toContain('"amount":5000')
    expect(captured[0]?.body).toContain('"comments":"customer request"')
  })

  it('get_balance sends a GET to /balances', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { status: 'success', data: [{ currency: 'NGN', available_balance: 5000 }] } } })
    const r = await flutterwaveConnector.operations.get_balance.execute(ctx({ apiKey: 'FLW-xxx' }), {})
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.flutterwave.com/v3/balances')
  })

  it('rejects when the secret key is missing', async () => {
    const r = await flutterwaveConnector.operations.verify_transaction.execute(ctx(), { transaction_id: '1' })
    expect(r.error).toBe('Flutterwave secret key is required')
  })

  it('surfaces a Flutterwave API error with the upstream message', async () => {
    stubFetch(() => ({ status: 400, json: { message: 'Invalid transaction id' } }))
    const r = await flutterwaveConnector.operations.verify_transaction.execute(ctx({ apiKey: 'FLW-xxx' }), { transaction_id: 'BAD' })
    expect(r.error).toBe('Invalid transaction id')
  })

  it('testConnection returns true on 200 and false on 401', async () => {
    stubFetch(() => ({ status: 200, json: { data: [] } }))
    expect(await flutterwaveConnector.testConnection!(ctx({ apiKey: 'FLW-xxx' }))).toBe(true)
    stubFetch(() => ({ status: 401, json: { message: 'Bad key' } }))
    expect(await flutterwaveConnector.testConnection!(ctx({ apiKey: 'FLW-bad' }))).toBe(false)
  })
})

// ─── M-Pesa (Daraja) ────────────────────────────────────────────────────

describe('mpesa connector registration', () => {
  it('is registered under the key mpesa', () => {
    const c = listConnectors().find(c => c.key === 'mpesa')
    expect(c).toBeDefined()
    expect(c?.name).toBe('M-Pesa')
  })

  it('exposes the 4 operations the templates need', () => {
    expect(listOperations('mpesa').sort()).toEqual(['get_transaction_status', 'query_balance', 'reverse_transaction', 'stk_push'].sort())
  })

  it('connector-sdk manifest lists mpesa with api_key and basic_auth', () => {
    const m = loadIntegrationManifest('mpesa')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['api_key', 'basic_auth'])
    expect(m?.operations.length).toBe(4)
  })

  it('automation hub legacy catalog includes mpesa', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'mpesa',\s*name:'M-Pesa',\s*category:'Payments'/)
  })
})

describe('mpesa connector OAuth2 access token exchange', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('exchanges an api_key shaped "consumerKey:consumerSecret" for a Bearer access token before the first call', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('/oauth/v1/generate')) return { status: 200, json: { access_token: 'MPESA-BEARER', expires_in: 3599 } }
      return { status: 200, json: { ResponseDescription: 'Success', ConversationID: 'c1' } }
    })
    await mpesaConnector.operations.query_balance.execute(
      ctx({ apiKey: 'consumer_key_xyz:consumer_secret_abc' }),
      { shortcode: '174379', initiator: 'test', security_credential: 'sec-cred', queue_timeout_url: 'https://t.co/qt', result_url: 'https://t.co/r' },
    )
    // First call is the OAuth exchange.
    expect(captured[0]?.url).toContain('https://api.safaricom.co.ke/oauth/v1/generate')
    expect(captured[0]?.headers['Authorization']).toMatch(/^Basic /)
    // Second call carries the Bearer token.
    expect(captured[1]?.url).toBe('https://api.safaricom.co.ke/mpesa/accountbalance/v1/query')
    expect(captured[1]?.headers['Authorization']).toBe('Bearer MPESA-BEARER')
  })

  it('also accepts basic_auth credentials with username=consumerKey, password=consumerSecret', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('/oauth/v1/generate')) return { status: 200, json: { access_token: 'MPESA-BEARER', expires_in: 3599 } }
      return { status: 200, json: { ResponseDescription: 'Success' } }
    })
    await mpesaConnector.operations.query_balance.execute(
      ctx({ type: 'basic_auth', username: 'consumer_key_xyz', password: 'consumer_secret_abc' } as Record<string, unknown>) as ConnectorContext,
      { shortcode: '174379', initiator: 'test', security_credential: 'sec-cred', queue_timeout_url: 'https://t.co/qt', result_url: 'https://t.co/r' },
    )
    expect(captured[0]?.headers['Authorization']).toMatch(/^Basic /)
    expect(captured[1]?.headers['Authorization']).toBe('Bearer MPESA-BEARER')
  })

  it('returns an error without making the API call when credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await mpesaConnector.operations.query_balance.execute(ctx({}), { shortcode: '174379', security_credential: 'x' })
    expect(r.error).toBe('M-Pesa consumer key and secret are required (store as api_key shaped "consumerKey:consumerSecret" or as basic_auth)')
    expect(called).toBe(false)
  })

  it('surfaces an OAuth failure with the upstream message', async () => {
    stubFetch(() => ({ status: 401, json: { errorMessage: 'Invalid consumer credentials' } }))
    const r = await mpesaConnector.operations.query_balance.execute(
      ctx({ apiKey: 'bad_key:bad_secret' }),
      { shortcode: '174379', security_credential: 'x' },
    )
    expect(r.error).toBe('Invalid consumer credentials')
  })
})

describe('mpesa connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('stk_push sends a POST to /stkpush/v1/processrequest with the right body shape', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('/oauth/v1/generate')) return { status: 200, json: { access_token: 'TOK', expires_in: 3599 } }
      return { status: 200, json: { ResponseDescription: 'Success', CustomerMessage: 'Success. Request accepted for processing' } }
    })
    const r = await mpesaConnector.operations.stk_push.execute(
      ctx({ apiKey: 'consumer_key:consumer_secret', shortcode: '174379', passkey: 'passkey-xxx' }),
      { business_short_code: '174379', phone: '254712345678', amount: 100, callback_url: 'https://t.co/cb', account_reference: 'ACME', transaction_desc: 'order #1001' },
    )
    expect(r.error).toBeUndefined()
    expect(captured[1]?.method).toBe('POST')
    expect(captured[1]?.url).toBe('https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.BusinessShortCode).toBe('174379')
    expect(body.PartyA).toBe('254712345678')
    expect(body.PhoneNumber).toBe('254712345678')
    expect(body.Amount).toBe(100)
    expect(body.CallBackURL).toBe('https://t.co/cb')
    expect(body.AccountReference).toBe('ACME')
    expect(body.TransactionDesc).toBe('order #1001')
    // Password and Timestamp must be present (Password is base64 of shortcode+passkey+timestamp).
    expect(body.Password).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
    expect(body.Timestamp).toMatch(/^\d{14}$/)
  })

  it('reverse_transaction sends a POST to /reversal/v1/request with the right body shape', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('/oauth/v1/generate')) return { status: 200, json: { access_token: 'TOK', expires_in: 3599 } }
      return { status: 200, json: { ResponseDescription: 'Success' } }
    })
    await mpesaConnector.operations.reverse_transaction.execute(
      ctx({ apiKey: 'consumer_key:consumer_secret' }),
      { transaction_id: 'TX123', receiver_party: '174379', security_credential: 'sec', amount: 500 },
    )
    expect(captured[1]?.url).toBe('https://api.safaricom.co.ke/mpesa/reversal/v1/request')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.CommandID).toBe('TransactionReversal')
    expect(body.TransactionID).toBe('TX123')
    expect(body.ReceiverParty).toBe('174379')
    expect(body.Amount).toBe(500)
  })

  it('get_transaction_status sends a POST to /transactionstatus/v1/query', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('/oauth/v1/generate')) return { status: 200, json: { access_token: 'TOK', expires_in: 3599 } }
      return { status: 200, json: { ResponseDescription: 'Success' } }
    })
    await mpesaConnector.operations.get_transaction_status.execute(
      ctx({ apiKey: 'consumer_key:consumer_secret' }),
      { transaction_id: 'TX123', party_a: '174379', security_credential: 'sec' },
    )
    expect(captured[1]?.url).toBe('https://api.safaricom.co.ke/mpesa/transactionstatus/v1/query')
  })

  it('stk_push rejects when phone is missing', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'TOK', expires_in: 3599 } }))
    const r = await mpesaConnector.operations.stk_push.execute(
      ctx({ apiKey: 'consumer_key:consumer_secret' }),
      { business_short_code: '174379', amount: 100, passkey: 'x', callback_url: 'https://t.co/cb' },
    )
    expect(r.error).toBe('phone (the customer phone number, format 2547XXXXXXXX) is required')
  })

  it('stk_push rejects when amount is not a number', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'TOK', expires_in: 3599 } }))
    const r = await mpesaConnector.operations.stk_push.execute(
      ctx({ apiKey: 'consumer_key:consumer_secret' }),
      { business_short_code: '174379', phone: '254712345678', amount: 'not-a-number', passkey: 'x', callback_url: 'https://t.co/cb' },
    )
    expect(r.error).toBe('amount (a non-negative integer) is required')
  })

  it('testConnection returns true on a valid OAuth exchange', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'TOK', expires_in: 3599 } }))
    const ok = await mpesaConnector.testConnection!(ctx({ apiKey: 'consumer_key:consumer_secret' }))
    expect(ok).toBe(true)
  })

  it('testConnection returns false on an OAuth failure', async () => {
    stubFetch(() => ({ status: 401, json: { errorMessage: 'Invalid' } }))
    const ok = await mpesaConnector.testConnection!(ctx({ apiKey: 'bad:bad' }))
    expect(ok).toBe(false)
  })
})
