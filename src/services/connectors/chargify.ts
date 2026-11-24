import { fetchToPublicHost } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Chargify billing connector. Base URL is the user Chargify site (e.g. https://acme.chargify.com).
 */
const BASE = '' // User-provided base URL

function chargify_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function chargify_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function chargify_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Chargify API error ${status}`
}

const chargifyConnector: ConnectorDefinition = {
  key: 'chargify',
  name: 'Chargify',
  operations: {
    list_subscriptions: {
      name: 'List Subscriptions',
      description: 'List subscriptions in Chargify',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargify_token(ctx)
        if (!token) return { data: null, error: 'Chargify API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargify base URL is required' }
        const url = `${baseUrl}/subscriptions.json`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: chargify_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargify_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargify request failed' }
        }
      },
    },
    get_subscription: {
      name: 'Get Subscription',
      description: 'Get a subscription by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargify_token(ctx)
        if (!token) return { data: null, error: 'Chargify API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargify base URL is required' }
        const url = `${baseUrl}/subscriptions/${String(input.subscription_id)}.json`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: chargify_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargify_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargify request failed' }
        }
      },
    },
    list_customers: {
      name: 'List Customers',
      description: 'List customers in Chargify',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = chargify_token(ctx)
        if (!token) return { data: null, error: 'Chargify API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Chargify base URL is required' }
        const url = `${baseUrl}/customers.json`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: chargify_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: chargify_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Chargify request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_customers` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await chargifyConnector.operations.list_customers.execute(ctx, {})
      if (result.error) { recordProbeFailure('chargify', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('chargify', probeError); return false }
  },
}

export default chargifyConnector
