import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * PayPal connector — uses a client_id/client_secret pair to obtain an
 * OAuth2 bearer token from PayPal, then calls the REST v2 APIs.
 * Supports both Live and Sandbox environments (default: Live).
 * API: https://developer.paypal.com/api/rest/
 */
const PAYPAL_BASE = 'https://api-m.paypal.com'
const PAYPAL_SANDBOX = 'https://api-m.sandbox.paypal.com'

function baseUrl(input: Record<string, unknown>): string {
  return input.sandbox ? PAYPAL_SANDBOX : PAYPAL_BASE
}

type PayPalAuth = { token: string; base: string }

async function getPayPalAccessToken(ctx: ConnectorContext, input: Record<string, unknown>): Promise<PayPalAuth | ConnectorResponse> {
  const clientId = String(ctx.auth.clientId || ctx.auth.client_id || ctx.auth.apiKey || '')
  const clientSecret = String(ctx.auth.clientSecret || ctx.auth.client_secret || '')
  if (!clientId || !clientSecret) return { data: null, error: 'PayPal client_id and client_secret are required' }
  const base = baseUrl(input)
  try {
    const response = await fetchWithoutRedirects(`${base}/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: 'grant_type=client_credentials',
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const errDesc = typeof (data as Record<string, unknown>)?.error_description === 'string' ? String((data as Record<string, unknown>).error_description) : `PayPal auth error ${response.status}`
      return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    return { token: String((data as Record<string, unknown>).access_token), base }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'PayPal auth request failed' }
  }
}

function isAuth(value: PayPalAuth | ConnectorResponse): value is PayPalAuth {
  return 'token' in value && 'base' in value
}

const paypalConnector: ConnectorDefinition = {
  key: 'paypal',
  name: 'PayPal',
  operations: {
    list_transactions: {
      name: 'List Transactions',
      description: 'List recent PayPal transactions',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = await getPayPalAccessToken(ctx, input)
        if (!isAuth(auth)) return auth
        const { token, base } = auth
        const pageSize = clampPageSize(Number(input.page_size || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${base}/v1/reporting/transactions?fields=all&page_size=${pageSize}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errDesc = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `PayPal API error ${response.status}`
            return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transactions: (data as Record<string, unknown>).transaction_details || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PayPal request failed' } }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get details of a PayPal order by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = await getPayPalAccessToken(ctx, input)
        if (!isAuth(auth)) return auth
        const { token, base } = auth
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${base}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errDesc = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `PayPal API error ${response.status}`
            return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PayPal request failed' } }
      },
    },
    create_order: {
      name: 'Create Order',
      description: 'Create a PayPal order for checkout. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = await getPayPalAccessToken(ctx, input)
        if (!isAuth(auth)) return auth
        const { token, base } = auth
        const currency = String(input.currency || 'USD')
        const amount = String(input.amount || '')
        if (!amount) return { data: null, error: 'amount is required' }
        const body: Record<string, unknown> = {
          intent: String(input.intent || 'CAPTURE'),
          purchase_units: [{
            amount: { currency_code: currency, value: amount },
            ...input.description ? { description: String(input.description) } : {},
          }],
        }
        try {
          const response = await fetchWithoutRedirects(`${base}/v2/checkout/orders`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errDesc = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `PayPal API error ${response.status}`
            return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PayPal request failed' } }
      },
    },
    capture_order: {
      name: 'Capture Order',
      description: 'Capture an approved PayPal order (finalizes the payment). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = await getPayPalAccessToken(ctx, input)
        if (!isAuth(auth)) return auth
        const { token, base } = auth
        const orderId = String(input.order_id || '')
        if (!orderId) return { data: null, error: 'order_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${base}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: '{}',
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errDesc = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `PayPal API error ${response.status}`
            return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, capture: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PayPal request failed' } }
      },
    },
    refund_payment: {
      name: 'Refund Payment',
      description: 'Refund a captured PayPal payment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = await getPayPalAccessToken(ctx, input)
        if (!isAuth(auth)) return auth
        const { token, base } = auth
        const captureId = String(input.capture_id || '')
        if (!captureId) return { data: null, error: 'capture_id is required' }
        const body: Record<string, unknown> = {}
        if (input.amount) {
          body.amount = { currency_code: String(input.currency || 'USD'), value: String(input.amount) }
        }
        try {
          const response = await fetchWithoutRedirects(`${base}/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errDesc = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `PayPal API error ${response.status}`
            return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, refund: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PayPal request failed' } }
      },
    },
    list_invoices: {
      name: 'List Invoices',
      description: 'List PayPal invoices',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = await getPayPalAccessToken(ctx, input)
        if (!isAuth(auth)) return auth
        const { token, base } = auth
        const pageSize = clampPageSize(Number(input.page_size || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${base}/v2/invoicing/invoices?page_size=${pageSize}&total_required=true`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errDesc = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `PayPal API error ${response.status}`
            return { data, error: errDesc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { invoices: (data as Record<string, unknown>).items || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PayPal request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const auth = await getPayPalAccessToken(ctx, {})
    if (!isAuth(auth)) {
      const reason = 'error' in auth && auth.error ? auth.error : 'PayPal token request failed'
      recordProbeFailure('paypal', new Error(reason))
      return false
    }
    return true
  },
}

export default paypalConnector
