import { fetchToPublicHost } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Marketo connector — uses an OAuth access token. The base URL is the user Marketo instance URL.
 */
const BASE = '' // User-provided base URL

function marketo_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function marketo_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function marketo_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Marketo API error ${status}`
}

const marketoConnector: ConnectorDefinition = {
  key: 'marketo',
  name: 'Marketo',
  operations: {
    list_leads: {
      name: 'List Leads',
      description: 'List leads from Marketo',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = marketo_token(ctx)
        if (!token) return { data: null, error: 'Marketo API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Marketo base URL is required' }
        const url = `${baseUrl}/rest/v1/leads.json`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: marketo_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: marketo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Marketo request failed' }
        }
      },
    },
    create_lead: {
      name: 'Create Lead',
      description: 'Create a new lead. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = marketo_token(ctx)
        if (!token) return { data: null, error: 'Marketo API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Marketo base URL is required' }
        const url = `${baseUrl}/rest/v1/leads.json`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: marketo_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: marketo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Marketo request failed' }
        }
      },
    },
    get_lead: {
      name: 'Get Lead',
      description: 'Get details of a specific lead by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = marketo_token(ctx)
        if (!token) return { data: null, error: 'Marketo API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Marketo base URL is required' }
        const url = `${baseUrl}/rest/v1/lead/${String(input.id)}.json`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: marketo_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: marketo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Marketo request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = marketo_token(ctx)
    const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || '')
    if (!token || !baseUrl) { recordProbeFailure('marketo', 'Marketo token and base URL are required'); return false }
    try {
      const response = await fetchToPublicHost(`${baseUrl}/rest/v1/activities/types.json`, {
        method: 'GET',
        headers: marketo_headers(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) { recordProbeFailure('marketo', `Marketo rejected the credentials (HTTP ${response.status})`); return false }
      return true
    } catch (probeError) { recordProbeFailure('marketo', probeError); return false }
  },
}

export default marketoConnector
