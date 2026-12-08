import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Mixpanel extra analytics operations. Uses an API secret. API: https://developer.mixpanel.com/
 */
const BASE = 'https://mixpanel.com/api/2.0'

function mixpanel_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function mixpanel_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function mixpanel_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Mixpanel Extra API error ${status}`
}

const mixpanel_extraConnector: ConnectorDefinition = {
  key: 'mixpanel_extra',
  name: 'Mixpanel Extra',
  operations: {
    list_events: {
      name: 'List Events',
      description: 'List events in Mixpanel',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/events`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: mixpanel_extra_headers(mixpanel_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mixpanel_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mixpanel Extra request failed' }
        }
      },
    },
    get_funnel: {
      name: 'Get Funnel',
      description: 'Get funnel data by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/funnels/${String(input.funnel_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: mixpanel_extra_headers(mixpanel_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mixpanel_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mixpanel Extra request failed' }
        }
      },
    },
  },
}

export default mixpanel_extraConnector
