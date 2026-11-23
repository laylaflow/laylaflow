import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Square connector — uses the v2 API with the access token in the
 * Authorization header (Bearer) and the Square environment in the
 * `environment` credential field (sandbox|production).
 * API: https://developer.squareup.com/reference/square
 */
const SQUARE_PROD = 'https://connect.squareup.com'
const SQUARE_SAND = 'https://connect.squareupsandbox.com'

function baseUrl(ctx: ConnectorContext): string {
  const env = String((ctx.auth as Record<string, unknown>).environment || (ctx.auth as Record<string, unknown>).sandbox || 'production')
  return env === 'sandbox' ? SQUARE_SAND : SQUARE_PROD
}

const squareConnector: ConnectorDefinition = {
  key: 'square',
  name: 'Square',
  operations: {
    list_payments: {
      name: 'List Payments',
      description: 'List recent Square payments',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/payments`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payments: (data as Record<string, unknown>).payments || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
    get_payment: {
      name: 'Get Payment',
      description: 'Get a Square payment by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        const paymentId = String(input.payment_id || '')
        if (!paymentId) return { data: null, error: 'payment_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/payments/${encodeURIComponent(paymentId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payment: (data as Record<string, unknown>).payment } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
    list_orders: {
      name: 'List Orders',
      description: 'List Square orders for a location',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        const locationId = String(input.location_id || '')
        if (!locationId) return { data: null, error: 'location_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/orders/search`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ location_ids: [locationId], limit: Math.min(Math.max(Number(input.limit || 20), 1), 100) }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { orders: (data as Record<string, unknown>).orders || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
    create_order: {
      name: 'Create Order',
      description: 'Create a Square order. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        const locationId = String(input.location_id || '')
        if (!locationId) return { data: null, error: 'location_id is required' }
        const lineItems = input.line_items
        if (!Array.isArray(lineItems) || lineItems.length === 0) return { data: null, error: 'line_items array is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/orders`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ order: { location_id: locationId, line_items: lineItems } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: (data as Record<string, unknown>).order } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
    list_customers: {
      name: 'List Customers',
      description: 'List Square customers',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/customers`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { customers: (data as Record<string, unknown>).customers || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
    create_customer: {
      name: 'Create Customer',
      description: 'Create a Square customer. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        const body: Record<string, unknown> = {}
        if (input.given_name) body.given_name = String(input.given_name)
        if (input.family_name) body.family_name = String(input.family_name)
        if (input.email_address) body.email_address = String(input.email_address)
        if (input.phone_number) body.phone_number = String(input.phone_number)
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/customers`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { customer: (data as Record<string, unknown>).customer } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
    refund_payment: {
      name: 'Refund Payment',
      description: 'Refund a Square payment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Square access token is required' }
        const paymentId = String(input.payment_id || '')
        if (!paymentId) return { data: null, error: 'payment_id is required' }
        const amount = Number(input.amount)
        if (!Number.isFinite(amount) || amount <= 0) return { data: null, error: 'amount is required' }
        const currency = String(input.currency || 'USD')
        try {
          const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/refunds`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ idempotency_key: `${paymentId}-${Date.now()}`, payment_id: paymentId, amount_money: { amount, currency } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).detail || '') : `Square API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { refund: (data as Record<string, unknown>).refund } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Square request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${baseUrl(ctx)}/v2/payments?limit=1`, {
        headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-12-18', Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('square', probeError); return false }
  },
}

export default squareConnector
