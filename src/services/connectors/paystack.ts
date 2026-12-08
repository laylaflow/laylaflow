import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Paystack workflow connector — lets a LaylaFlow workflow act on a customer's
 * Paystack account (verify a payment, fetch a customer, refund a charge, etc.)
 * using the customer's own Paystack secret key. Distinct from the platform
 * billing service in src/services/billing-paystack.ts which uses the
 * operator's PAYSTACK_SECRET_KEY to bill for LaylaFlow subscriptions.
 *
 * Auth: the Paystack Secret Key (Bearer). The customer stores it as the
 * connector credential (api_key auth type). API:
 * https://paystack.com/docs/api/
 *
 * Operations cover the 150-template library's needs: verify_transaction,
 * list_transactions, get_customer, create_customer, refund_charge,
 * initiate_refund, and list_banks (used in M-Pesa/NGN bank transfer flows).
 */
const paystackConnector: ConnectorDefinition = {
  key: 'paystack',
  name: 'Paystack',
  operations: {
    verify_transaction: {
      name: 'Verify Transaction',
      description: 'Verify a Paystack transaction by reference. Returns the status and amount in the smallest currency unit.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Paystack secret key is required' }
        const reference = String(input.reference || '')
        if (!reference) return { data: null, error: 'reference is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Paystack API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Paystack request failed' }
        }
      },
    },
    list_transactions: {
      name: 'List Transactions',
      description: 'List recent Paystack transactions (default 25, max 100 per Paystack)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Paystack secret key is required' }
        const perPage = clampPageSize(Number(input.perPage || input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ perPage: String(perPage) })
        if (input.status) params.set('status', String(input.status))
        if (input.from) params.set('from', String(input.from))
        if (input.to) params.set('to', String(input.to))

        try {
          const response = await fetchWithoutRedirects(`https://api.paystack.co/transaction?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Paystack API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transactions: (data as Record<string, unknown>).data || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Paystack request failed' }
        }
      },
    },
    get_customer: {
      name: 'Get Customer',
      description: 'Get a Paystack customer by id or customer code',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Paystack secret key is required' }
        const customerId = String(input.customer_id || input.customer_code || '')
        if (!customerId) return { data: null, error: 'customer_id or customer_code is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.paystack.co/customer/${encodeURIComponent(customerId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Paystack API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Paystack request failed' }
        }
      },
    },
    create_customer: {
      name: 'Create Customer',
      description: 'Create a Paystack customer. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Paystack secret key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const first_name = input.first_name ? String(input.first_name) : undefined
        const last_name = input.last_name ? String(input.last_name) : undefined
        const phone = input.phone ? String(input.phone) : undefined

        const body: Record<string, unknown> = { email }
        if (first_name) body.first_name = first_name
        if (last_name) body.last_name = last_name
        if (phone) body.phone = phone

        try {
          const response = await fetchWithoutRedirects('https://api.paystack.co/customer', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Paystack API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Paystack request failed' }
        }
      },
    },
    initiate_refund: {
      name: 'Initiate Refund',
      description: 'Refund a Paystack transaction by reference. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Paystack secret key is required' }
        const reference = String(input.reference || '')
        if (!reference) return { data: null, error: 'reference is required' }
        const body: Record<string, unknown> = { transaction: reference }
        if (input.amount !== undefined && input.amount !== null && input.amount !== '') {
          const amount = Number(input.amount)
          if (!Number.isSafeInteger(amount) || amount <= 0) {
            return { data: null, error: 'amount must be a positive safe integer in the currency minor unit' }
          }
          body.amount = amount
        }
        // Paystack accepts customer_note and merchant_note; keep the old
        // "note" input as a backwards-compatible alias for customer_note.
        const customerNote = input.customer_note ?? input.note
        if (customerNote !== undefined && customerNote !== null && String(customerNote).trim()) {
          body.customer_note = String(customerNote).trim()
        }
        if (input.merchant_note !== undefined && input.merchant_note !== null && String(input.merchant_note).trim()) {
          body.merchant_note = String(input.merchant_note).trim()
        }
        if (input.refund_reference !== undefined && input.refund_reference !== null && input.refund_reference !== '') {
          const refundReference = String(input.refund_reference).trim()
          if (!/^[A-Za-z0-9_-]{8,64}$/.test(refundReference)) {
            return { data: null, error: 'refund_reference must be 8-64 characters using letters, digits, underscores, or hyphens' }
          }
          body.reference = refundReference
        }

        try {
          const response = await fetchWithoutRedirects('https://api.paystack.co/refund', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Paystack API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Paystack request failed' }
        }
      },
    },
    list_banks: {
      name: 'List Banks',
      description: 'List banks for a country (NG, GH, ZA, KE) — used for bank-transfer flows',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Paystack secret key is required' }
        const country = String(input.country || 'nigeria')
        const params = new URLSearchParams({ country })
        if (input.gateway) params.set('gateway', String(input.gateway))

        try {
          const response = await fetchWithoutRedirects(`https://api.paystack.co/bank?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Paystack API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { banks: (data as Record<string, unknown>).data || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Paystack request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      // The list_banks endpoint with a tiny country filter is a cheap,
      // non-mutating call to verify the secret key works.
      const response = await fetchWithoutRedirects('https://api.paystack.co/bank?country=nigeria&perPage=1', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('paystack', probeError)
      return false
    }
  },
}

export default paystackConnector
