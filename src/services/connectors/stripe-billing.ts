import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Stripe Billing connector — recurring billing surface (Subscriptions,
 * Invoices, Plans). Uses the same Secret API Key (Bearer) as the core
 * Stripe connector; this module is keyed separately (`stripe_billing`) so
 * recurring-billing workflows have their own circuit breaker and operation
 * manifest, and the core `stripe` module remains scoped to one-off
 * charges/customers/payment intents.
 * API: https://stripe.com/docs/api
 *
 * Stripe's REST API uses application/x-www-form-urlencoded bodies with
 * bracket-style nested keys (e.g. `items[0][price]=price_123`); we build
 * those by hand from operation inputs.
 */
const STRIPE_BASE = 'https://api.stripe.com/v1'

function stripeToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

/** Flatten a value tree into Stripe's bracket-encoded form params. */
function flattenStripeParams(prefix: string, value: unknown, out: Array<[string, string]>): void {
  if (value === null || value === undefined) return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const key = `${prefix}[${i}]`
      const item = value[i]
      if (item !== null && typeof item === 'object') flattenStripeParams(key, item, out)
      else out.push([key, String(item)])
    }
    return
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flattenStripeParams(prefix ? `${prefix}[${k}]` : k, v, out)
    }
    return
  }
  out.push([prefix, String(value)])
}

function buildStripeForm(body: Record<string, unknown>): string {
  const pairs: Array<[string, string]> = []
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined || v === null) continue
    flattenStripeParams(k, v, pairs)
  }
  return new URLSearchParams(pairs).toString()
}

function stripeHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' }
}

function stripeError(data: unknown, status: number): string {
  const err = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
  if (err && typeof err.message === 'string') return err.message
  return `Stripe Billing API error ${status}`
}

const stripeBillingConnector: ConnectorDefinition = {
  key: 'stripe_billing',
  name: 'Stripe Billing',
  operations: {
    list_subscriptions: {
      name: 'List Subscriptions',
      description: 'List Stripe subscriptions',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const limit = clampPageSize(Number(input.limit || 10), { fallback: 10, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.starting_after) params.set('starting_after', String(input.starting_after))
        if (input.ending_before) params.set('ending_before', String(input.ending_before))
        if (input.customer) params.set('customer', String(input.customer))
        if (input.price) params.set('price', String(input.price))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/subscriptions?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { subscriptions: (data as Record<string, unknown>).data || [], has_more: (data as Record<string, unknown>).has_more } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    get_subscription: {
      name: 'Get Subscription',
      description: 'Get a single Stripe subscription by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const subscriptionId = String(input.subscription_id || input.id || '')
        if (!subscriptionId) return { data: null, error: 'subscription_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    create_subscription: {
      name: 'Create Subscription',
      description: 'Create a Stripe subscription. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const customer = String(input.customer || '')
        if (!customer) return { data: null, error: 'customer is required (the Stripe customer ID)' }
        const items = input.items
        if (!Array.isArray(items) || items.length === 0) return { data: null, error: 'items is required (array of { price, quantity? })' }
        const body: Record<string, unknown> = { customer, items }
        if (input.coupon) body.coupon = String(input.coupon)
        if (input.promotion_code) body.promotion_code = String(input.promotion_code)
        if (input.trial_period_days) body.trial_period_days = Number(input.trial_period_days)
        if (input.billing_cycle_anchor) body.billing_cycle_anchor = Number(input.billing_cycle_anchor)
        if (input.cancel_at_period_end !== undefined) body.cancel_at_period_end = Boolean(input.cancel_at_period_end)
        if (input.default_payment_method) body.default_payment_method = String(input.default_payment_method)
        if (input.metadata && typeof input.metadata === 'object') body.metadata = input.metadata
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/subscriptions`, {
            method: 'POST',
            headers: stripeHeaders(token),
            body: buildStripeForm(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    cancel_subscription: {
      name: 'Cancel Subscription',
      description: 'Cancel a Stripe subscription (DELETE). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const subscriptionId = String(input.subscription_id || input.id || '')
        if (!subscriptionId) return { data: null, error: 'subscription_id is required' }
        const params = new URLSearchParams()
        if (input.invoice_now !== undefined) params.set('invoice_now', String(Boolean(input.invoice_now)))
        if (input.prorate !== undefined) params.set('prorate', String(Boolean(input.prorate)))
        if (input.cancellation_details && typeof input.cancellation_details === 'object') {
          const cd = input.cancellation_details as Record<string, unknown>
          if (cd.reason) params.set('cancellation_details[reason]', String(cd.reason))
          if (cd.feedback) params.set('cancellation_details[feedback]', String(cd.feedback))
          if (cd.comment) params.set('cancellation_details[comment]', String(cd.comment))
        }
        const url = `${STRIPE_BASE}/subscriptions/${encodeURIComponent(subscriptionId)}` + (params.toString() ? `?${params.toString()}` : '')
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'DELETE',
            headers: stripeHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    update_subscription: {
      name: 'Update Subscription',
      description: 'Update a Stripe subscription (POST /v1/subscriptions/{id}). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const subscriptionId = String(input.subscription_id || input.id || '')
        if (!subscriptionId) return { data: null, error: 'subscription_id is required' }
        const body: Record<string, unknown> = {}
        if (input.items && Array.isArray(input.items)) body.items = input.items
        if (input.coupon !== undefined) body.coupon = String(input.coupon)
        if (input.cancel_at_period_end !== undefined) body.cancel_at_period_end = Boolean(input.cancel_at_period_end)
        if (input.default_payment_method) body.default_payment_method = String(input.default_payment_method)
        if (input.prorate !== undefined) body.prorate = Boolean(input.prorate)
        if (input.metadata && typeof input.metadata === 'object') body.metadata = input.metadata
        if (input.billing_cycle_anchor) body.billing_cycle_anchor = String(input.billing_cycle_anchor)
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (items, coupon, default_payment_method, metadata, etc.)' }
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
            method: 'POST',
            headers: stripeHeaders(token),
            body: buildStripeForm(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    list_invoices: {
      name: 'List Invoices',
      description: 'List Stripe invoices',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const limit = clampPageSize(Number(input.limit || 10), { fallback: 10, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.customer) params.set('customer', String(input.customer))
        if (input.subscription) params.set('subscription', String(input.subscription))
        if (input.status) params.set('status', String(input.status))
        if (input.starting_after) params.set('starting_after', String(input.starting_after))
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/invoices?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { invoices: (data as Record<string, unknown>).data || [], has_more: (data as Record<string, unknown>).has_more } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    list_plans: {
      name: 'List Plans',
      description: 'List Stripe plans (legacy recurring price objects)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const limit = clampPageSize(Number(input.limit || 10), { fallback: 10, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.active !== undefined) params.set('active', String(Boolean(input.active)))
        if (input.product) params.set('product', String(input.product))
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/plans?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { plans: (data as Record<string, unknown>).data || [], has_more: (data as Record<string, unknown>).has_more } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
    create_plan: {
      name: 'Create Plan',
      description: 'Create a Stripe plan (legacy recurring price). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = stripeToken(ctx)
        if (!token) return { data: null, error: 'Stripe API key is required' }
        const amount = input.amount
        if (amount === undefined || amount === null || amount === '') return { data: null, error: 'amount is required (the price in cents)' }
        const currency = String(input.currency || '')
        if (!currency) return { data: null, error: 'currency is required (e.g. "usd")' }
        const interval = String(input.interval || '')
        if (!interval) return { data: null, error: 'interval is required (day/week/month/year)' }
        const body: Record<string, unknown> = {
          amount: Number(amount),
          currency,
          interval,
        }
        if (input.id) body.id = String(input.id)
        if (input.product) body.product = String(input.product)
        if (input.product_name && !input.product) body.product = JSON.stringify({ name: String(input.product_name) })
        if (input.nickname) body.nickname = String(input.nickname)
        if (input.interval_count) body.interval_count = Number(input.interval_count)
        if (input.usage_type) body.usage_type = String(input.usage_type)
        if (input.tiers && Array.isArray(input.tiers)) body.tiers = input.tiers
        if (input.metadata && typeof input.metadata === 'object') body.metadata = input.metadata
        try {
          const response = await fetchWithoutRedirects(`${STRIPE_BASE}/plans`, {
            method: 'POST',
            headers: stripeHeaders(token),
            body: buildStripeForm(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: stripeError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { plan: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Stripe Billing request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = stripeToken(ctx)
    if (!token) return false
    try {
      // /v1/plans is a small read-only surface that verifies the secret key.
      const response = await fetchWithoutRedirects(`${STRIPE_BASE}/plans?limit=1`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('stripe_billing', probeError); return false }
  },
}

export default stripeBillingConnector
