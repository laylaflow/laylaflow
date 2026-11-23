import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Pipedrive extra operations. Uses an API token. API: https://developers.pipedrive.com/
 */
const BASE = 'https://api.pipedrive.com/v1'

function pipedrive_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function pipedrive_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function pipedrive_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Pipedrive Extra API error ${status}`
}

const pipedrive_extraConnector: ConnectorDefinition = {
  key: 'pipedrive_extra',
  name: 'Pipedrive Extra',
  operations: {
    list_deals: {
      name: 'List Deals',
      description: 'List deals in Pipedrive',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/deals`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pipedrive_extra_headers(pipedrive_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pipedrive_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pipedrive Extra request failed' }
        }
      },
    },
    get_deal: {
      name: 'Get Deal',
      description: 'Get a deal by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/deals/${String(input.deal_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pipedrive_extra_headers(pipedrive_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pipedrive_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pipedrive Extra request failed' }
        }
      },
    },
    list_activities: {
      name: 'List Activities',
      description: 'List activities',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/activities`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: pipedrive_extra_headers(pipedrive_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pipedrive_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pipedrive Extra request failed' }
        }
      },
    },
    create_activity: {
      name: 'Create Activity',
      description: 'Create an activity. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/activities`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: pipedrive_extra_headers(pipedrive_extra_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: pipedrive_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Pipedrive Extra request failed' }
        }
      },
    },
  },
}

export default pipedrive_extraConnector
