import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Ontraport CRM connector. Uses an API App ID + Key. API: https://docs.ontraport.com/
 */
const BASE = 'https://api.ontraport.com/2'

function ontraport_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function ontraport_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function ontraport_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Ontraport API error ${status}`
}

const ontraportConnector: ConnectorDefinition = {
  key: 'ontraport',
  name: 'Ontraport',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in Ontraport',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ontraport_token(ctx)
        if (!token) return { data: null, error: 'Ontraport API key is required' }
        const url = `${BASE}/Contacts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: ontraport_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: ontraport_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Ontraport request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a contact by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ontraport_token(ctx)
        if (!token) return { data: null, error: 'Ontraport API key is required' }
        const url = `${BASE}/Contacts/${String(input.id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: ontraport_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: ontraport_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Ontraport request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a new contact. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ontraport_token(ctx)
        if (!token) return { data: null, error: 'Ontraport API key is required' }
        const url = `${BASE}/Contacts`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: ontraport_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: ontraport_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Ontraport request failed' }
        }
      },
    },
  },
}

export default ontraportConnector
