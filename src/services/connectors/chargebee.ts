import { fetchToPublicHost } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Chargebee subscription billing connector. Base URL is the user Chargebee site (e.g. https://acme.chargebee.com/api/v2).
 */
const BASE = '' // User-provided base URL

function chargebee_token(ctx: ConnectorContext): string {
  return String(ctx.auth.username || '')
}

function chargebee_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function chargebee_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Chargebee API error ${status}`
}

const chargebeeConnector: ConnectorDefinition = {
  key: 'chargebee',
  name: 'Chargebee',
  operations: {
    list_subscriptions: {
      name: 'List Subscriptions',
      description: 'List subscriptions in Chargebee',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargebee_token(ctx)
        if (!token) return { data: null, error: 'Chargebee API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargebee base URL is required' }
        const url = `${baseUrl}/api/v2/subscriptions`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: chargebee_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargebee_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargebee request failed' }
        }
      },
    },
    get_subscription: {
      name: 'Get Subscription',
      description: 'Get a subscription by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargebee_token(ctx)
        if (!token) return { data: null, error: 'Chargebee API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargebee base URL is required' }
        const url = `${baseUrl}/api/v2/subscriptions/${String(input.subscription_id)}`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: chargebee_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargebee_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargebee request failed' }
        }
      },
    },
    create_subscription: {
      name: 'Create Subscription',
      description: 'Create a new subscription. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargebee_token(ctx)
        if (!token) return { data: null, error: 'Chargebee API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargebee base URL is required' }
        const url = `${baseUrl}/api/v2/subscriptions`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: chargebee_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargebee_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargebee request failed' }
        }
      },
    },
    list_invoices: {
      name: 'List Invoices',
      description: 'List invoices in Chargebee',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargebee_token(ctx)
        if (!token) return { data: null, error: 'Chargebee API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargebee base URL is required' }
        const url = `${baseUrl}/api/v2/invoices`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: chargebee_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargebee_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargebee request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_subscriptions` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await chargebeeConnector.operations.list_subscriptions.execute(ctx, {})
      if (result.error) { recordProbeFailure('chargebee', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('chargebee', probeError); return false }
  },
}

export default chargebeeConnector
