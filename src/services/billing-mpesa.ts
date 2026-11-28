/**
 * M-Pesa (Safaricom Daraja) billing service — STK Push rails for Kenya.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Implements the Daraja Lipa na M-Pesa Online (STK Push) flow:
 *  - getAccessToken: OAuth client-credentials token, cached in-process
 *    until 60s before its Daraja-provided expiry
 *  - initiateStkPush: triggers the customer's payment prompt (STK)
 *  - queryStkStatus: server-side transaction status for an initiated push
 *  - parseStkCallback: strict shape extraction for the public callback body
 *
 * Security contract (the callback route enforces every step):
 *  1. A callback is bound to a checkout request we issued (mpesa_stk_requests,
 *     migration 0105) — a callback for an unknown CheckoutRequestID is dropped.
 *  2. Daraja does not sign callback bodies, so trust comes from verifying the
 *     status SERVER-SIDE via the query API before granting anything.
 *  3. The sha256 replay guard (migration 0105) makes deliveries at-most-once.
 *  4. The org/plan binding lives in the issued row, never in the callback.
 *
 * M-Pesa STK is a one-time charge rail: a grant covers the current 30-day
 * period and renewals re-trigger a push (Paystack remains the recurring rail).
 *
 * Env: MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_SHORTCODE,
 *      MPESA_PASSKEY, and optionally MPESA_BASE_URL (default
 *      https://api.safaricom.co.ke; the sandbox works too).
 */

import { safeFetch } from '@/lib/safe-fetch'

const DEFAULT_BASE_URL = 'https://api.safaricom.co.ke'
const TOKEN_REFRESH_MARGIN_MS = 60_000

export type FetchImpl = typeof safeFetch

function getEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

function getBaseUrl(): string {
  const raw = process.env.MPESA_BASE_URL || DEFAULT_BASE_URL
  return raw.replace(/\/+$/, '')
}

// ─── Token cache ─────────────────────────────────────────────────────────

interface CachedToken {
  token: string
  expiresAtMs: number
}

let tokenCache: CachedToken | null = null

export interface AccessTokenResult {
  access_token: string
  expires_in: string
}

async function fetchAccessToken(fetchImpl: FetchImpl, now = Date.now()): Promise<string> {
  if (tokenCache && tokenCache.expiresAtMs > now + TOKEN_REFRESH_MARGIN_MS) {
    return tokenCache.token
  }
  const credentials = Buffer.from(`${getEnv('MPESA_CONSUMER_KEY')}:${getEnv('MPESA_CONSUMER_SECRET')}`).toString('base64')
  const res = await fetchImpl(`${getBaseUrl()}/oauth/v1/generate?grant_type=client_credentials`, {
    method: 'GET',
    headers: { Authorization: `Basic ${credentials}` },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`M-Pesa token request failed (${res.status}): ${text.slice(0, 500)}`)
  }
  const body = await res.json() as AccessTokenResult
  if (!body.access_token || typeof body.access_token !== 'string') {
    throw new Error('M-Pesa token response missing access_token')
  }
  const expiresInSeconds = Number(body.expires_in)
  const ttlMs = (Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600) * 1000
  tokenCache = { token: body.access_token, expiresAtMs: now + ttlMs }
  return body.access_token
}

/** Test hook: drop the cached OAuth token so the next call re-authenticates. */
export function resetMpesaTokenForTest(): void {
  tokenCache = null
}

// ─── STK helpers ─────────────────────────────────────────────────────────

/**
 * Daraja timestamp format: YYYYMMDDHHmmss. UTC is used so the same value
 * feeds both the Password construction and the request field consistently.
 */
export function stkTimestamp(date = new Date()): string {
  const p = (n: number, width: number) => String(n).padStart(width, '0')
  return (
    `${p(date.getUTCFullYear(), 4)}${p(date.getUTCMonth() + 1, 2)}${p(date.getUTCDate(), 2)}` +
    `${p(date.getUTCHours(), 2)}${p(date.getUTCMinutes(), 2)}${p(date.getUTCSeconds(), 2)}`
  )
}

/** Password = base64(shortcode + passkey + timestamp) — Daraja's exact recipe. */
export function stkPassword(timestamp: string, shortcode = getEnv('MPESA_SHORTCODE'), passkey = getEnv('MPESA_PASSKEY')): string {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64')
}

/** Normalize a Kenyan MSISDN to the 2547XXXXXXXX / 2541XXXXXXXX form. */
export function normalizeKenyanPhone(raw: string): string | null {
  const digits = raw.replace(/[\s()+-]/g, '')
  if (/^254(7|1)\d{8}$/.test(digits)) return digits
  if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`
  if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`
  return null
}

// ─── STK push ────────────────────────────────────────────────────────────

export interface StkPushParams {
  amount: number
  phone: string
  /** AccountReference shows in the customer's STK prompt (org-scoped). */
  accountReference: string
  transactionDesc: string
  /** URL Daraja calls with the result (our public callback route). */
  callbackUrl: string
}

export interface StkPushResult {
  MerchantRequestID: string
  CheckoutRequestID: string
  ResponseCode: string
  ResponseDescription: string
  CustomerMessage: string
}

export async function initiateStkPush(params: StkPushParams, fetchImpl: FetchImpl = safeFetch): Promise<StkPushResult> {
  const token = await fetchAccessToken(fetchImpl)
  const shortcode = getEnv('MPESA_SHORTCODE')
  const timestamp = stkTimestamp()
  const res = await fetchImpl(`${getBaseUrl()}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: stkPassword(timestamp, shortcode),
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(params.amount),
      PartyA: params.phone,
      PartyB: shortcode,
      PhoneNumber: params.phone,
      CallBackURL: params.callbackUrl,
      AccountReference: params.accountReference,
      TransactionDesc: params.transactionDesc,
    }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`M-Pesa STK push failed (${res.status}): ${text.slice(0, 500)}`)
  }
  const body = await res.json() as StkPushResult
  if (body.ResponseCode !== '0') {
    throw new Error(`M-Pesa STK push rejected: ${body.ResponseDescription || body.ResponseCode}`)
  }
  return body
}

// ─── Status query ────────────────────────────────────────────────────────

export interface StkQueryResult {
  ResponseCode: string
  ResponseDescription: string
  MerchantRequestID?: string
  CheckoutRequestID?: string
  ResultCode?: string
  ResultDesc?: string
}

/** Ask Daraja for the outcome of an initiated push. `ResultCode` "0" = paid. */
export async function queryStkStatus(checkoutRequestId: string, fetchImpl: FetchImpl = safeFetch): Promise<StkQueryResult> {
  const token = await fetchAccessToken(fetchImpl)
  const shortcode = getEnv('MPESA_SHORTCODE')
  const timestamp = stkTimestamp()
  const res = await fetchImpl(`${getBaseUrl()}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: stkPassword(timestamp, shortcode),
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`M-Pesa status query failed (${res.status}): ${text.slice(0, 500)}`)
  }
  return res.json() as Promise<StkQueryResult>
}

// ─── Callback parsing (pure) ─────────────────────────────────────────────

export interface ParsedStkCallback {
  checkoutRequestId: string
  merchantRequestId: string
  resultCode: number
  resultDesc: string
  amount: number | null
  mpesaReceiptNumber: string | null
}

/**
 * Strict extraction of the Daraja STK callback body. Returns null for any
 * malformed, foreign or unexpected shape — the caller must not guess.
 * CallbackMetadata items are identified by Name: 1=Amount, 2=receipt.
 */
export function parseStkCallback(rawBody: string): ParsedStkCallback | null {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return null
  }
  const cb = (body as { Body?: { stkCallback?: Record<string, unknown> } })?.Body?.stkCallback
  if (!cb || typeof cb !== 'object') return null
  const checkoutRequestId = typeof cb.CheckoutRequestID === 'string' ? cb.CheckoutRequestID : ''
  const merchantRequestId = typeof cb.MerchantRequestID === 'string' ? cb.MerchantRequestID : ''
  const resultCode = typeof cb.ResultCode === 'number' ? cb.ResultCode : Number(cb.ResultCode)
  const resultDesc = typeof cb.ResultDesc === 'string' ? cb.ResultDesc : ''
  if (!checkoutRequestId || !Number.isInteger(resultCode)) return null

  if (resultCode !== 0) {
    return { checkoutRequestId, merchantRequestId, resultCode, resultDesc, amount: null, mpesaReceiptNumber: null }
  }

  const items = (cb.CallbackMetadata as { Item?: Array<{ Name?: unknown; Value?: unknown }> } | undefined)?.Item
  if (!Array.isArray(items)) return null
  let amount: number | null = null
  let receipt: string | null = null
  for (const item of items) {
    if (item?.Name === 1 && Number.isFinite(Number(item.Value))) amount = Number(item.Value)
    if (item?.Name === 2 && typeof item.Value === 'string') receipt = item.Value
  }
  return { checkoutRequestId, merchantRequestId, resultCode, resultDesc, amount, mpesaReceiptNumber: receipt }
}
