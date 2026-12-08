import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Recurly subscription billing connector. Uses an API key. API: https://developers.recurly.com/
 */
const BASE = 'https://v3.recurly.com'

function recurly_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function recurly_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function recurly_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Recurly API error ${status}`
}

const recurlyConnector: ConnectorDefinition = {
  key: 'recurly',
  name: 'Recurly',
  operations: {
    list_accounts: {
      name: 'List Accounts',
      description: 'List accounts in Recurly',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = recurly_token(ctx)
        if (!token) return { data: null, error: 'Recurly API key is required' }
        const url = `${BASE}/accounts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: recurly_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: recurly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Recurly request failed' }
        }
      },
    },
    get_account: {
      name: 'Get Account',
      description: 'Get an account by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = recurly_token(ctx)
        if (!token) return { data: null, error: 'Recurly API key is required' }
        const url = `${BASE}/accounts/${String(input.account_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: recurly_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: recurly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Recurly request failed' }
        }
      },
    },
    list_subscriptions: {
      name: 'List Subscriptions',
      description: 'List subscriptions',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = recurly_token(ctx)
        if (!token) return { data: null, error: 'Recurly API key is required' }
        const url = `${BASE}/subscriptions`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: recurly_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: recurly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Recurly request failed' }
        }
      },
    },
    create_subscription: {
      name: 'Create Subscription',
      description: 'Create a new subscription. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = recurly_token(ctx)
        if (!token) return { data: null, error: 'Recurly API key is required' }
        const url = `${BASE}/subscriptions`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: recurly_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: recurly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Recurly request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_accounts` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await recurlyConnector.operations.list_accounts.execute(ctx, {})
      if (result.error) { recordProbeFailure('recurly', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('recurly', probeError); return false }
  },
}

export default recurlyConnector
