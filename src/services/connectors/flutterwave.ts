import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Flutterwave workflow connector — lets a LaylaFlow workflow act on a
 * customer's Flutterwave account (verify a payment, fetch a customer,
 * initiate a refund, etc.). Distinct from the platform billing service
 * in src/services/billing-flutterwave.ts which handles LaylaFlow's own
 * subscription billing.
 *
 * Auth: the Flutterwave Secret Key (Bearer). The customer stores it as
 * the connector credential (api_key auth type). API:
 * https://developer.flutterwave.com/reference_endpoints/
 *
 * Flutterwave uses the FLW_SECRET_KEY environment variable for platform
 * billing. The customer-facing connector takes the secret key from the
 * credential vault (api_key auth type) — never from the environment.
 */
const flutterwaveConnector: ConnectorDefinition = {
  key: 'flutterwave',
  name: 'Flutterwave',
  operations: {
    verify_transaction: {
      name: 'Verify Transaction',
      description: 'Verify a Flutterwave transaction by id. Returns the status, amount and currency.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Flutterwave secret key is required' }
        const id = String(input.transaction_id || input.id || '')
        if (!id) return { data: null, error: 'transaction_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(id)}/verify`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Flutterwave API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Flutterwave request failed' }
        }
      },
    },
    list_transactions: {
      name: 'List Transactions',
      description: 'List recent Flutterwave transactions (default 25, max 100)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Flutterwave secret key is required' }
        const perPage = clampPageSize(Number(input.perPage || input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ page: '1' })
        if (input.status) params.set('status', String(input.status))
        if (input.from) params.set('from', String(input.from))
        if (input.to) params.set('to', String(input.to))

        try {
          const response = await fetchWithoutRedirects(`https://api.flutterwave.com/v3/transactions?${params.toString()}&per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Flutterwave API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { transactions: (data as Record<string, unknown>).data || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Flutterwave request failed' }
        }
      },
    },
    initiate_refund: {
      name: 'Initiate Refund',
      description: 'Refund a Flutterwave transaction by id. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Flutterwave secret key is required' }
        const id = String(input.transaction_id || '')
        if (!id) return { data: null, error: 'transaction_id is required' }
        const body: Record<string, unknown> = {}
        if (input.amount !== undefined && input.amount !== null && input.amount !== '') {
          const amount = Number(input.amount)
          // Flutterwave v3 documents refund amount as a positive int32 in
          // the transaction currency's smallest unit.
          if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2_147_483_647) {
            return { data: null, error: 'amount must be a positive 32-bit integer in the currency minor unit' }
          }
          body.amount = amount
        }
        if (input.comments) body.comments = String(input.comments)

        try {
          const response = await fetchWithoutRedirects(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(id)}/refund`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Flutterwave API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Flutterwave request failed' }
        }
      },
    },
    get_customer: {
      name: 'Get Customer',
      description: 'Get a Flutterwave customer by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Flutterwave secret key is required' }
        const id = String(input.customer_id || input.id || '')
        if (!id) return { data: null, error: 'customer_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.flutterwave.com/v3/customers/${encodeURIComponent(id)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Flutterwave API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Flutterwave request failed' }
        }
      },
    },
    create_customer: {
      name: 'Create Customer',
      description: 'Create a Flutterwave customer. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Flutterwave secret key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = { email }
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.phone) body.phone = String(input.phone)

        try {
          const response = await fetchWithoutRedirects('https://api.flutterwave.com/v3/customers', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Flutterwave API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Flutterwave request failed' }
        }
      },
    },
    get_balance: {
      name: 'Get Wallet Balance',
      description: 'Get the Flutterwave wallet balances for each currency',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Flutterwave secret key is required' }

        try {
          const response = await fetchWithoutRedirects('https://api.flutterwave.com/v3/balances', {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Flutterwave API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Flutterwave request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      // The balances endpoint is a cheap read that needs a valid key.
      const response = await fetchWithoutRedirects('https://api.flutterwave.com/v3/balances', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('flutterwave', probeError)
      return false
    }
  },
}

export default flutterwaveConnector
