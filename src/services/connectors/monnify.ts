import { createHash } from 'node:crypto'
import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Monnify (Moniepoint) connector — collections, reserved accounts and bank-account checks.
 * Auth: POST /api/v1/auth/login with Basic base64(apiKey:secretKey) returns a bearer token valid for one hour.
 * The token is kept in memory for a short time so a busy workflow does not log in on every step.
 * Live: https://api.monnify.com   Sandbox: https://sandbox.monnify.com
 * Docs: https://developers.monnify.com/api
 */
const LIVE = 'https://api.monnify.com'
const SANDBOX = 'https://sandbox.monnify.com'
const TOKEN_TTL_MS = 50 * 60 * 1000

const tokenCache = new Map<string, { token: string; expiresAt: number }>()

type Envelope = { requestSuccessful?: boolean; responseMessage?: string; responseCode?: string; responseBody?: unknown }

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')
const invalid = (error: string): ConnectorResponse => ({ data: null, error, code: 'INVALID_INPUT', retryable: false })

function baseUrl(input: Record<string, unknown>): string {
  return input.sandbox === true || input.sandbox === 'true' ? SANDBOX : LIVE
}

function credentials(ctx: ConnectorContext): { apiKey: string; secret: string } | null {
  const apiKey = text(ctx.auth.apiKey) || text(ctx.auth.key_id)
  const secret = text(ctx.auth.secret_key) || text(ctx.auth.key_secret) || text(ctx.auth.password)
  return apiKey && secret ? { apiKey, secret } : null
}

function failure(label: string, response: Response, data: unknown): ConnectorResponse {
  const message = data && typeof data === 'object' ? text((data as Envelope).responseMessage) : ''
  return { data: null, error: message || `${label} error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
}

async function login(ctx: ConnectorContext, base: string): Promise<{ token: string } | ConnectorResponse> {
  const creds = credentials(ctx)
  if (!creds) return { data: null, error: 'Monnify API key and secret key are required', code: 'AUTH_MISSING', retryable: false }
  const cacheKey = createHash('sha256').update(`${base}\n${creds.apiKey}\n${creds.secret}`).digest('hex')
  const cached = tokenCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return { token: cached.token }
  try {
    const response = await fetchWithoutRedirects(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${creds.apiKey}:${creds.secret}`).toString('base64')}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson<Envelope>(response)
    if (!response.ok) return failure('Monnify login', response, data)
    const body = data.responseBody && typeof data.responseBody === 'object' ? data.responseBody as Record<string, unknown> : {}
    const token = text(body.accessToken)
    if (!data.requestSuccessful || !token) return { data: null, error: text(data.responseMessage) || 'Monnify did not return an access token', code: 'AUTH_FAILED', retryable: false }
    tokenCache.set(cacheKey, { token, expiresAt: Date.now() + TOKEN_TTL_MS })
    return { token }
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : 'Monnify login failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
  }
}

async function call(
  ctx: ConnectorContext,
  input: Record<string, unknown>,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<ConnectorResponse> {
  const base = baseUrl(input)
  const auth = await login(ctx, base)
  if (!('token' in auth)) return auth
  try {
    const response = await fetchWithoutRedirects(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson<Envelope>(response)
    if (response.status === 401) {
      // The cached token was rejected: drop it so the next call logs in again.
      tokenCache.clear()
    }
    if (!response.ok) return failure('Monnify API', response, data)
    if (data.requestSuccessful === false) return { data: null, error: text(data.responseMessage) || 'Monnify rejected the request', code: 'PROVIDER_REJECTED', retryable: false }
    return { data: data.responseBody ?? null }
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : 'Monnify request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
  }
}

function contractCode(ctx: ConnectorContext, input: Record<string, unknown>): string {
  return text(input.contract_code) || text(ctx.auth.contract_code)
}

function positiveAmount(value: unknown): number | null {
  const amount = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) return null
  return Math.round(amount * 100) / 100
}

const monnifyConnector: ConnectorDefinition = {
  key: 'monnify',
  name: 'Monnify',
  operations: {
    get_transaction: {
      name: 'Get Transaction',
      description: 'Check a Monnify payment by its transaction reference (the MNFY|… value)',
      async execute(ctx, input) {
        const reference = text(input.transaction_reference)
        if (!reference) return invalid('transaction_reference is required')
        return call(ctx, input, 'GET', `/api/v2/transactions/${encodeURIComponent(reference)}`)
      },
    },
    find_transaction: {
      name: 'Find Transaction by Payment Reference',
      description: 'Check a Monnify payment using the payment reference you set when you created it',
      async execute(ctx, input) {
        const reference = text(input.payment_reference)
        if (!reference) return invalid('payment_reference is required')
        return call(ctx, input, 'GET', `/api/v2/merchant/transactions/query?paymentReference=${encodeURIComponent(reference)}`)
      },
    },
    create_payment_link: {
      name: 'Create Payment Link',
      description: 'Start a Monnify checkout and get a link the customer can pay on',
      async execute(ctx, input) {
        const amount = positiveAmount(input.amount)
        if (amount === null) return invalid('amount must be a positive number')
        const paymentReference = text(input.payment_reference)
        if (!paymentReference || paymentReference.length > 100) return invalid('payment_reference is required and must be at most 100 characters')
        const code = contractCode(ctx, input)
        if (!code) return invalid('contract_code is required (set it on the connection or on this step)')
        const redirectUrl = text(input.redirect_url)
        if (redirectUrl && !/^https:\/\//i.test(redirectUrl)) return invalid('redirect_url must start with https://')
        const email = text(input.customer_email)
        if (!email || !email.includes('@')) return invalid('customer_email is required')
        return call(ctx, input, 'POST', '/api/v1/merchant/transactions/init-transaction', {
          amount,
          customerName: text(input.customer_name) || email,
          customerEmail: email,
          paymentReference,
          paymentDescription: text(input.description) || 'Payment',
          currencyCode: text(input.currency) || 'NGN',
          contractCode: code,
          ...(redirectUrl ? { redirectUrl } : {}),
        })
      },
    },
    create_reserved_account: {
      name: 'Create Reserved Account',
      description: 'Create a dedicated bank account number for a customer (needs their BVN or NIN)',
      async execute(ctx, input) {
        const accountReference = text(input.account_reference)
        if (!accountReference || accountReference.length > 100) return invalid('account_reference is required and must be at most 100 characters')
        const code = contractCode(ctx, input)
        if (!code) return invalid('contract_code is required (set it on the connection or on this step)')
        const email = text(input.customer_email)
        if (!email || !email.includes('@')) return invalid('customer_email is required')
        const bvn = text(input.customer_bvn)
        const nin = text(input.customer_nin)
        if (!bvn && !nin) return invalid('customer_bvn or customer_nin is required')
        if (bvn && !/^\d{11}$/.test(bvn)) return invalid('customer_bvn must be 11 digits')
        if (nin && !/^\d{11}$/.test(nin)) return invalid('customer_nin must be 11 digits')
        return call(ctx, input, 'POST', '/api/v2/bank-transfer/reserved-accounts', {
          accountReference,
          accountName: text(input.account_name) || text(input.customer_name) || email,
          currencyCode: text(input.currency) || 'NGN',
          contractCode: code,
          customerEmail: email,
          customerName: text(input.customer_name) || email,
          ...(bvn ? { bvn } : {}),
          ...(nin ? { nin } : {}),
          getAllAvailableBanks: input.all_banks !== false,
        })
      },
    },
    get_reserved_account: {
      name: 'Get Reserved Account',
      description: 'Get a customer’s reserved account details by your account reference',
      async execute(ctx, input) {
        const reference = text(input.account_reference)
        if (!reference) return invalid('account_reference is required')
        return call(ctx, input, 'GET', `/api/v2/bank-transfer/reserved-accounts/${encodeURIComponent(reference)}`)
      },
    },
    get_account_name: {
      name: 'Validate Bank Account',
      description: 'Look up the account name for a Nigerian bank account number and bank code',
      async execute(ctx, input) {
        const accountNumber = text(input.account_number)
        const bankCode = text(input.bank_code)
        if (!/^\d{10}$/.test(accountNumber)) return invalid('account_number must be 10 digits')
        if (!/^\d{3,6}$/.test(bankCode)) return invalid('bank_code must be 3 to 6 digits')
        return call(ctx, input, 'GET', `/api/v2/disbursements/account/validate?accountNumber=${accountNumber}&bankCode=${bankCode}`)
      },
    },
    get_wallet_balance: {
      name: 'Get Wallet Balance',
      description: 'Get the balance of your Monnify wallet',
      async execute(ctx, input) {
        const accountNumber = text(input.wallet_account_number)
        if (!/^\d{6,15}$/.test(accountNumber)) return invalid('wallet_account_number is required (digits only)')
        return call(ctx, input, 'GET', `/api/v2/disbursements/wallet-balance?accountNumber=${accountNumber}`)
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const result = await login(ctx, LIVE)
    if (!('token' in result)) {
      // Keys made for the sandbox only log in on the sandbox host, so try that before reporting failure.
      const sandbox = await login(ctx, SANDBOX)
      if ('token' in sandbox) return true
      recordProbeFailure('monnify', new Error(result.error || 'Monnify login failed'))
      return false
    }
    return true
  },
}

export default monnifyConnector
