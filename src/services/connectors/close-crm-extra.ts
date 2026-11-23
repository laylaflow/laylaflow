import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Close CRM extra operations. Uses an API key. API: https://developer.close.com/
 */
const BASE = 'https://api.close.com/api/v1'

function close_crm_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function close_crm_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function close_crm_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Close CRM Extra API error ${status}`
}

const close_crm_extraConnector: ConnectorDefinition = {
  key: 'close_crm_extra',
  name: 'Close CRM Extra',
  operations: {
    list_leads: {
      name: 'List Leads',
      description: 'List leads in Close CRM',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/lead/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: close_crm_extra_headers(close_crm_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: close_crm_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Close CRM Extra request failed' }
        }
      },
    },
    get_lead: {
      name: 'Get Lead',
      description: 'Get a lead by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/lead/${String(input.lead_id)}/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: close_crm_extra_headers(close_crm_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: close_crm_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Close CRM Extra request failed' }
        }
      },
    },
    list_activities: {
      name: 'List Activities',
      description: 'List activities',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/activity/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: close_crm_extra_headers(close_crm_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: close_crm_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Close CRM Extra request failed' }
        }
      },
    },
  },
}

export default close_crm_extraConnector
