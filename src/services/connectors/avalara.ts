import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Avalara tax compliance connector. Uses a licensed account token. API: https://developer.avalara.com/
 */
const BASE = 'https://rest.avatax.com'

function avalara_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function avalara_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function avalara_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Avalara API error ${status}`
}

const avalaraConnector: ConnectorDefinition = {
  key: 'avalara',
  name: 'Avalara',
  operations: {
    list_transactions: {
      name: 'List Transactions',
      description: 'List transactions in Avalara',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/api/v2/transactions`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: avalara_headers(avalara_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: avalara_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Avalara request failed' }
        }
      },
    },
    get_transaction: {
      name: 'Get Transaction',
      description: 'Get a transaction by code',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/api/v2/companies/${String(input.company_code)}/transactions/${String(input.transaction_code)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: avalara_headers(avalara_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: avalara_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Avalara request failed' }
        }
      },
    },
    create_transaction: {
      name: 'Create Transaction',
      description: 'Create a transaction. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/api/v2/transactions/create`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: avalara_headers(avalara_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: avalara_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Avalara request failed' }
        }
      },
    },
  },

  // AvaTax answers /utilities/ping with 200 even for bad credentials; `authenticated` carries the verdict.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = avalara_token(ctx)
    if (!token) { recordProbeFailure('avalara', 'Avalara API key is required'); return false }
    try {
      const response = await fetchWithoutRedirects(`${BASE}/api/v2/utilities/ping`, {
        method: 'GET',
        headers: avalara_headers(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) { recordProbeFailure('avalara', `Avalara ping failed with HTTP ${response.status}`); return false }
      const data = await readBoundedJson(response) as Record<string, unknown> | null
      if (data?.authenticated !== true) { recordProbeFailure('avalara', 'Avalara rejected the credentials'); return false }
      return true
    } catch (probeError) { recordProbeFailure('avalara', probeError); return false }
  },
}

export default avalaraConnector
