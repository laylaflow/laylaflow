import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * Stripe connector — uses Secret API Key auth. The Charges API is retained for legacy compatibility; Stripe now recommends PaymentIntents.
 * API: https://docs.stripe.com/api
 */
const stripeConnector: ConnectorDefinition = {
  key: 'stripe',
  name: 'Stripe',
  operations: {
    create_charge: {
      name: 'Create Charge',
      description: 'Create a one-off charge. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Stripe API key is required' }

        const { amount, currency = 'usd', customer_id, source, description, metadata } = input
        const amountMinor = Number(amount)
        const currencyCode = String(currency).toLowerCase()
        if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
          return { data: null, error: 'amount must be a positive integer in the currency minor unit' }
        }
        if (!/^[a-z]{3}$/.test(currencyCode)) {
          return { data: null, error: 'currency must be a three-letter ISO currency code' }
        }
        if (!customer_id && !source) {
          return { data: null, error: 'customer_id or source is required to charge a payment method' }
        }
        const body: Record<string, unknown> = { amount: amountMinor, currency: currencyCode }
        if (customer_id) body.customer = String(customer_id)
        if (source) body.source = String(source)
        if (description) body.description = String(description)
        if (metadata) body.metadata = metadata

        try {
          const response = await fetchWithoutRedirects('https://api.stripe.com/v1/charges', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams(
              Object.entries(body).flatMap(([k, v]) => {
                if (typeof v === 'object' && v !== null) {
                  return Object.entries(v as Record<string, unknown>).map(([sk, sv]) => [`${k}[${sk}]`, String(sv)] as [string, string])
                }
                return [[k, String(v)] as [string, string]]
              }),
            ).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            return { data, error: errMsg?.message as string || `Stripe API error ${response.status}`, code: String(errMsg?.type || ''), retryable: response.status === 429, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { chargeId: data.id, status: data.status } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Stripe request failed' }
        }
      },
    },
    list_customers: {
      name: 'List Customers',
      description: 'List Stripe customers',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Stripe API key is required' }

        const { limit = 10, email, starting_after } = input
        const params = new URLSearchParams({ limit: String(clampPageSize(limit, { fallback: 10, max: 100 })) })
        if (email) params.set('email', String(email))
        if (starting_after) params.set('starting_after', String(starting_after))

        try {
          const response = await fetchWithoutRedirects(`https://api.stripe.com/v1/customers?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `Stripe API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { customers: data.data, hasMore: data.has_more } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Stripe request failed' }
        }
      },
    },
    create_customer: {
      name: 'Create Customer',
      description: 'Create a new customer. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Stripe API key is required' }

        const { email, name, description, metadata } = input
        const body = new URLSearchParams()
        if (email) body.set('email', String(email))
        if (name) body.set('name', String(name))
        if (description) body.set('description', String(description))
        if (metadata && typeof metadata === 'object') {
          for (const [k, v] of Object.entries(metadata as Record<string, unknown>)) {
            body.set(`metadata[${k}]`, String(v))
          }
        }

        try {
          const response = await fetchWithoutRedirects('https://api.stripe.com/v1/customers', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            return { data, error: errMsg?.message as string || `Stripe API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { customerId: data.id, email: data.email, name: data.name } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Stripe request failed' }
        }
      },
    },
    create_payment_intent: {
      name: 'Create Payment Intent',
      description: 'Create a payment intent for checkout. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'Stripe API key is required' }

        const { amount, currency = 'usd', customer_id, payment_method_types, metadata } = input
        const amountMinor = Number(amount)
        const currencyCode = String(currency).toLowerCase()
        if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
          return { data: null, error: 'amount must be a positive integer in the currency minor unit' }
        }
        if (!/^[a-z]{3}$/.test(currencyCode)) {
          return { data: null, error: 'currency must be a three-letter ISO currency code' }
        }
        if (payment_method_types !== undefined && (!Array.isArray(payment_method_types) || payment_method_types.length === 0 || payment_method_types.some(x => typeof x !== 'string' || !/^[a-z_]+$/.test(x)))) {
          return { data: null, error: 'payment_method_types must be a non-empty array of valid method names' }
        }
        const body: Record<string, unknown> = {
          amount: amountMinor,
          currency: currencyCode,
          payment_method_types: Array.isArray(payment_method_types) ? payment_method_types : ['card'],
        }
        if (customer_id) body.customer = String(customer_id)
        if (metadata) body.metadata = metadata

        try {
          const response = await fetchWithoutRedirects('https://api.stripe.com/v1/payment_intents', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams(
              Object.entries(body).flatMap(([k, v]) => {
                if (Array.isArray(v)) return v.map((item) => [`${k}[]`, String(item)] as [string, string])
                return [[k, String(v)] as [string, string]]
              }),
            ).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `Stripe API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { clientSecret: data.client_secret, id: data.id, status: data.status } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Stripe request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.apiKey) return false
    try {
      const response = await fetchWithoutRedirects('https://api.stripe.com/v1/balance', {
        headers: { Authorization: `Bearer ${ctx.auth.apiKey}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('stripe', probeError)
      return false
    }
  },
}

export default stripeConnector
