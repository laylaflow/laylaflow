import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Brex connector — uses an API key. API: https://developer.brex.com/
 */
const BASE = 'https://platform.brexapi.com/v1'

function brex_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function brex_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function brex_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Brex API error ${status}`
}

const brexConnector: ConnectorDefinition = {
  key: 'brex',
  name: 'Brex',
  operations: {
    list_accounts: {
      name: 'List Accounts',
      description: 'List cash accounts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = brex_token(ctx)
        if (!token) return { data: null, error: 'Brex API key is required' }
        const url = `${BASE}/accounts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: brex_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: brex_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Brex request failed' }
        }
      },
    },
    list_transactions: {
      name: 'List Transactions',
      description: 'List transactions for an account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = brex_token(ctx)
        if (!token) return { data: null, error: 'Brex API key is required' }
        const url = `${BASE}/transactions?account_id=${String(input.account_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: brex_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: brex_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Brex request failed' }
        }
      },
    },
    list_cards: {
      name: 'List Cards',
      description: 'List cards for the user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = brex_token(ctx)
        if (!token) return { data: null, error: 'Brex API key is required' }
        const url = `${BASE}/cards`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: brex_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: brex_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Brex request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_accounts` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await brexConnector.operations.list_accounts.execute(ctx, {})
      if (result.error) { recordProbeFailure('brex', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('brex', probeError); return false }
  },
}

export default brexConnector
