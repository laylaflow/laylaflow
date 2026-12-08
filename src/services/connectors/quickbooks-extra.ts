import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * QuickBooks extra operations. Uses an OAuth access token. API: https://developer.intuit.com/
 */
const BASE = 'https://quickbooks.api.intuit.com/v3'

function quickbooks_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function quickbooks_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function quickbooks_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `QuickBooks Extra API error ${status}`
}

const quickbooks_extraConnector: ConnectorDefinition = {
  key: 'quickbooks_extra',
  name: 'QuickBooks Extra',
  operations: {
    list_customers: {
      name: 'List Customers',
      description: 'List customers in QuickBooks',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/company/${String(input.realm_id)}/query`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: quickbooks_extra_headers(quickbooks_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: quickbooks_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks Extra request failed' }
        }
      },
    },
    get_customer: {
      name: 'Get Customer',
      description: 'Get a customer by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/company/${String(input.realm_id)}/customer/${String(input.customer_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: quickbooks_extra_headers(quickbooks_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: quickbooks_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks Extra request failed' }
        }
      },
    },
    create_invoice: {
      name: 'Create Invoice',
      description: 'Create an invoice. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/company/${String(input.realm_id)}/invoice`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: quickbooks_extra_headers(quickbooks_extra_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: quickbooks_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'QuickBooks Extra request failed' }
        }
      },
    },
  },
}

export default quickbooks_extraConnector
