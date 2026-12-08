import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Ramp connector — uses an API key. API: https://docs.ramp.com/
 */
const BASE = 'https://api.ramp.com/developer/v1'

function ramp_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function ramp_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function ramp_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Ramp API error ${status}`
}

const rampConnector: ConnectorDefinition = {
  key: 'ramp',
  name: 'Ramp',
  operations: {
    list_transactions: {
      name: 'List Transactions',
      description: 'List card transactions',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ramp_token(ctx)
        if (!token) return { data: null, error: 'Ramp API key is required' }
        const url = `${BASE}/transactions`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: ramp_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: ramp_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Ramp request failed' }
        }
      },
    },
    list_cards: {
      name: 'List Cards',
      description: 'List cards',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ramp_token(ctx)
        if (!token) return { data: null, error: 'Ramp API key is required' }
        const url = `${BASE}/cards`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: ramp_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: ramp_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Ramp request failed' }
        }
      },
    },
    list_reimbursements: {
      name: 'List Reimbursements',
      description: 'List reimbursements',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ramp_token(ctx)
        if (!token) return { data: null, error: 'Ramp API key is required' }
        const url = `${BASE}/reimbursements`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: ramp_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: ramp_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Ramp request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_cards` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await rampConnector.operations.list_cards.execute(ctx, {})
      if (result.error) { recordProbeFailure('ramp', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('ramp', probeError); return false }
  },
}

export default rampConnector
