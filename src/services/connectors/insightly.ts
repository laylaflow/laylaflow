import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Insightly CRM connector — uses an API key. The base URL is the user Insightly instance URL.
 */
const BASE = '' // User-provided base URL

function insightly_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function insightly_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function insightly_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Insightly API error ${status}`
}

const insightlyConnector: ConnectorDefinition = {
  key: 'insightly',
  name: 'Insightly',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in Insightly',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = insightly_token(ctx)
        if (!token) return { data: null, error: 'Insightly API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Insightly base URL is required' }
        const url = `${baseUrl}/v3.1/Contacts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: insightly_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: insightly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Insightly request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a new contact. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = insightly_token(ctx)
        if (!token) return { data: null, error: 'Insightly API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Insightly base URL is required' }
        const url = `${baseUrl}/v3.1/Contacts`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: insightly_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: insightly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Insightly request failed' }
        }
      },
    },
    list_opportunities: {
      name: 'List Opportunities',
      description: 'List opportunities in Insightly',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = insightly_token(ctx)
        if (!token) return { data: null, error: 'Insightly API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Insightly base URL is required' }
        const url = `${baseUrl}/v3.1/Opportunities`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: insightly_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: insightly_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Insightly request failed' }
        }
      },
    },
  },
}

export default insightlyConnector
