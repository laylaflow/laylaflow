import { afterEach, describe, expect, it } from 'bun:test'
import monnifyConnector from '@/services/connectors/monnify'
import { isReadOperationKey, isWriteOperationKey } from '@/lib/write-operations'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const ctx = (extra: Record<string, unknown> = {}) => ({ auth: { type: 'api_key' as const, apiKey: `key-${Math.random()}`, secret_key: 'secret', ...extra }, env: {} })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stub(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return handler(String(input), init)
  }) as unknown as typeof fetch
  return calls
}

const loginOk = () => json({ requestSuccessful: true, responseMessage: 'success', responseCode: '0', responseBody: { accessToken: 'tok-1', expiresIn: 3567 } })

describe('Monnify connector', () => {
  it('logs in with Basic auth, then reads a transaction with the bearer token and an encoded reference', async () => {
    const calls = stub(url => url.endsWith('/api/v1/auth/login') ? loginOk() : json({ requestSuccessful: true, responseBody: { paymentStatus: 'PAID' } }))
    const result = await monnifyConnector.operations.get_transaction.execute(ctx(), { transaction_reference: 'MNFY|67|2022' })
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ paymentStatus: 'PAID' })
    expect(calls[0].url).toBe('https://api.monnify.com/api/v1/auth/login')
    expect(String((calls[0].init?.headers as Record<string, string>).Authorization)).toStartWith('Basic ')
    expect(calls[1].url).toBe('https://api.monnify.com/api/v2/transactions/MNFY%7C67%7C2022')
    expect((calls[1].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-1')
  })

  it('uses the sandbox host when asked and reuses the login token', async () => {
    const c = ctx()
    const calls = stub(url => url.includes('/auth/login') ? loginOk() : json({ requestSuccessful: true, responseBody: {} }))
    await monnifyConnector.operations.find_transaction.execute(c, { payment_reference: 'ref-1', sandbox: true })
    await monnifyConnector.operations.find_transaction.execute(c, { payment_reference: 'ref-2', sandbox: true })
    expect(calls.filter(call => call.url.includes('/auth/login')).length).toBe(1)
    expect(calls[0].url.startsWith('https://sandbox.monnify.com')).toBe(true)
  })

  it('creates a payment link with every field Monnify requires', async () => {
    const calls = stub(url => url.includes('/auth/login') ? loginOk() : json({ requestSuccessful: true, responseBody: { checkoutUrl: 'https://pay.example/x', transactionReference: 'MNFY|1' } }))
    const result = await monnifyConnector.operations.create_payment_link.execute(ctx({ contract_code: '123456' }), { amount: '2500.5', payment_reference: 'order-9', customer_email: 'ana@example.com', redirect_url: 'https://shop.example/thanks' })
    expect(result.error).toBeUndefined()
    const body = JSON.parse(String(calls[1].init?.body))
    expect(body).toMatchObject({ amount: 2500.5, paymentReference: 'order-9', customerEmail: 'ana@example.com', currencyCode: 'NGN', contractCode: '123456', redirectUrl: 'https://shop.example/thanks' })
    expect(calls[1].url).toBe('https://api.monnify.com/api/v1/merchant/transactions/init-transaction')
  })

  it('rejects bad input before any network call', async () => {
    const calls = stub(() => loginOk())
    const op = monnifyConnector.operations
    expect((await op.create_payment_link.execute(ctx(), { amount: 0, payment_reference: 'r', customer_email: 'a@b.c' })).error).toContain('amount')
    expect((await op.create_payment_link.execute(ctx(), { amount: 5, payment_reference: 'r', customer_email: 'a@b.c' })).error).toContain('contract_code')
    expect((await op.create_payment_link.execute(ctx({ contract_code: '1' }), { amount: 5, payment_reference: 'r', customer_email: 'a@b.c', redirect_url: 'http://x' })).error).toContain('https')
    expect((await op.create_reserved_account.execute(ctx({ contract_code: '1' }), { account_reference: 'a', customer_email: 'a@b.c' })).error).toContain('customer_bvn or customer_nin')
    expect((await op.get_account_name.execute(ctx(), { account_number: '123', bank_code: '058' })).error).toContain('10 digits')
    expect(calls.length).toBe(0)
  })

  it('creates a reserved account with bvn and the documented field names', async () => {
    const calls = stub(url => url.includes('/auth/login') ? loginOk() : json({ requestSuccessful: true, responseBody: { accountReference: 'cust-1' } }))
    const result = await monnifyConnector.operations.create_reserved_account.execute(ctx({ contract_code: '99' }), { account_reference: 'cust-1', customer_email: 'a@b.com', customer_name: 'Ana', customer_bvn: '12345678901' })
    expect(result.error).toBeUndefined()
    expect(JSON.parse(String(calls[1].init?.body))).toMatchObject({ accountReference: 'cust-1', contractCode: '99', bvn: '12345678901', currencyCode: 'NGN', getAllAvailableBanks: true })
  })

  it('reports provider messages and missing keys without leaking the secret', async () => {
    stub(() => json({ requestSuccessful: false, responseMessage: 'Invalid credentials' }, 401))
    const failed = await monnifyConnector.operations.get_wallet_balance.execute(ctx(), { wallet_account_number: '1234567890' })
    expect(failed.error).toBe('Invalid credentials')
    expect(JSON.stringify(failed)).not.toContain('secret')
    const missing = await monnifyConnector.operations.get_wallet_balance.execute({ auth: { type: 'api_key' }, env: {} }, { wallet_account_number: '1234567890' })
    expect(missing.code).toBe('AUTH_MISSING')
  })

  it('is classified safely: reads are reads, creates are writes', () => {
    for (const key of ['get_transaction', 'find_transaction', 'get_reserved_account', 'get_account_name', 'get_wallet_balance']) expect(isReadOperationKey(key)).toBe(true)
    for (const key of ['create_payment_link', 'create_reserved_account']) expect(isWriteOperationKey(key)).toBe(true)
  })
})
