import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Splitwise expense sharing connector. Uses an OAuth access token. API: https://dev.splitwise.com/
 */
const BASE = 'https://secure.splitwise.com/api/v3.0'

function splitwise_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function splitwise_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function splitwise_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Splitwise API error ${status}`
}

const splitwiseConnector: ConnectorDefinition = {
  key: 'splitwise',
  name: 'Splitwise',
  operations: {
    list_expenses: {
      name: 'List Expenses',
      description: 'List expenses in Splitwise',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitwise_token(ctx)
        if (!token) return { data: null, error: 'Splitwise API key is required' }
        const url = `${BASE}/get_expenses`
        try {
          const response = await fetchWithoutRedirects(url, { method: 'GET', headers: splitwise_headers(token), signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: splitwise_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Splitwise request failed' }
        }
      },
    },
    get_expense: {
      name: 'Get Expense',
      description: 'Get an expense by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitwise_token(ctx)
        if (!token) return { data: null, error: 'Splitwise API key is required' }
        const url = `${BASE}/get_expense/${String(input.expense_id)}`
        try {
          const response = await fetchWithoutRedirects(url, { method: 'GET', headers: splitwise_headers(token), signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: splitwise_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Splitwise request failed' }
        }
      },
    },
    create_expense: {
      name: 'Create Expense',
      description: 'Create a new expense. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitwise_token(ctx)
        if (!token) return { data: null, error: 'Splitwise API key is required' }
        const url = `${BASE}/create_expense`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, { method: 'POST', headers: splitwise_headers(token, true), body, signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: splitwise_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Splitwise request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_expenses` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await splitwiseConnector.operations.list_expenses.execute(ctx, {})
      if (result.error) { recordProbeFailure('splitwise', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('splitwise', probeError); return false }
  },
}

export default splitwiseConnector
