import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { constantTimeEquals } from '@/lib/crypto'
import crypto from 'node:crypto'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Razorpay connector — uses Key ID + Key Secret (HTTP Basic).
 * API: https://razorpay.com/docs/api/
 */
const RAZORPAY_BASE = 'https://api.razorpay.com/v1'

const razorpayConnector: ConnectorDefinition = {
  key: 'razorpay',
  name: 'Razorpay',
  operations: {
    list_payments: {
      name: 'List Payments',
      description: 'List recent Razorpay payments',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
        const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
        if (!keyId || !keySecret) return { data: null, error: 'Razorpay key_id and key_secret are required' }
        const count = clampPageSize(input.count, { fallback: 10, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/payments?count=${count}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payments: (data as Record<string, unknown>).items || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Razorpay request failed' } }
      },
    },
    get_payment: {
      name: 'Get Payment',
      description: 'Get a Razorpay payment by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
        const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
        if (!keyId || !keySecret) return { data: null, error: 'Razorpay key_id and key_secret are required' }
        const paymentId = String(input.payment_id || '')
        if (!paymentId) return { data: null, error: 'payment_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/payments/${encodeURIComponent(paymentId)}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payment: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Razorpay request failed' } }
      },
    },
    capture_payment: {
      name: 'Capture Payment',
      description: 'Capture an authorized Razorpay payment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
        const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
        if (!keyId || !keySecret) return { data: null, error: 'Razorpay key_id and key_secret are required' }
        const paymentId = String(input.payment_id || '')
        if (!paymentId) return { data: null, error: 'payment_id is required' }
        const amount = Number(input.amount)
        if (!Number.isSafeInteger(amount) || amount <= 0) return { data: null, error: 'amount must be a positive safe integer in the currency minor unit' }
        const currency = String(input.currency || 'INR').toUpperCase()
        if (!/^[A-Z]{3}$/.test(currency)) return { data: null, error: 'currency must be a three-letter ISO currency code' }
        try {
          const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/payments/${encodeURIComponent(paymentId)}/capture`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams({ amount: String(amount), currency }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { payment: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Razorpay request failed' } }
      },
    },
    refund_payment: {
      name: 'Refund Payment',
      description: 'Refund a Razorpay payment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
        const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
        if (!keyId || !keySecret) return { data: null, error: 'Razorpay key_id and key_secret are required' }
        const paymentId = String(input.payment_id || '')
        if (!paymentId) return { data: null, error: 'payment_id is required' }
        const body: Record<string, string> = {}
        if (input.amount !== undefined && input.amount !== null && input.amount !== '') {
          const amount = Number(input.amount)
          if (!Number.isSafeInteger(amount) || amount <= 0) {
            return { data: null, error: 'amount must be a positive safe integer in the currency minor unit' }
          }
          body.amount = String(amount)
        }
        if (input.notes && typeof input.notes === 'object' && !Array.isArray(input.notes)) body.notes = JSON.stringify(input.notes)
        try {
          const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/payments/${encodeURIComponent(paymentId)}/refund`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams(body).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { refund: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Razorpay request failed' } }
      },
    },
    create_order: {
      name: 'Create Order',
      description: 'Create a Razorpay order for checkout. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
        const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
        if (!keyId || !keySecret) return { data: null, error: 'Razorpay key_id and key_secret are required' }
        const amount = Number(input.amount)
        if (!Number.isSafeInteger(amount) || amount <= 0) return { data: null, error: 'amount must be a positive safe integer in the currency minor unit' }
        const currency = String(input.currency || 'INR').toUpperCase()
        if (!/^[A-Z]{3}$/.test(currency)) return { data: null, error: 'currency must be a three-letter ISO currency code' }
        const body: Record<string, unknown> = { amount, currency, payment_capture: 1 }
        if (input.receipt) body.receipt = String(input.receipt)
        if (input.notes && typeof input.notes === 'object') body.notes = input.notes
        try {
          const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/orders`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { order: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Razorpay request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a contact in Razorpay. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
        const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
        if (!keyId || !keySecret) return { data: null, error: 'Razorpay key_id and key_secret are required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const type = String(input.type || 'employee')
        const body: Record<string, unknown> = { name, email, type }
        if (input.contact) body.contact = String(input.contact)
        try {
          const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/contacts`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.error; const errMsg = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).description || '') : `Razorpay API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Razorpay request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const keyId = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key_id || '')
    const keySecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).key_secret || '')
    if (!keyId || !keySecret) return false
    try {
      const response = await fetchWithoutRedirects(`${RAZORPAY_BASE}/payments?count=1`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('razorpay', probeError); return false }
  },
}

/** Verify the signature on a Razorpay payment callback. */
export function verifyRazorpaySignature(paymentId: string, orderId: string, signature: string, secret: string): boolean {
  const body = `${orderId}|${paymentId}`
  const expected = crypto.createHmac('sha256', secret).update(body).digest('hex')
  // Length-agnostic constant-time compare: a malformed signature of a
  // different length can no longer throw (raw timingSafeEqual did).
  return constantTimeEquals(signature, expected)
}

export default razorpayConnector
