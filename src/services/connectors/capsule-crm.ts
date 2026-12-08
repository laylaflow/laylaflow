import { fetchToPublicHost } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Capsule CRM connector — uses a personal access token. The base URL is the user Capsule instance URL.
 */
const BASE = '' // User-provided base URL

function capsule_crm_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function capsule_crm_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function capsule_crm_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Capsule CRM API error ${status}`
}

const capsule_crmConnector: ConnectorDefinition = {
  key: 'capsule_crm',
  name: 'Capsule CRM',
  operations: {
    list_parties: {
      name: 'List Parties',
      description: 'List parties (contacts) in Capsule',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = capsule_crm_token(ctx)
        if (!token) return { data: null, error: 'Capsule CRM API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Capsule CRM base URL is required' }
        const url = `${baseUrl}/api/v2/parties`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: capsule_crm_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: capsule_crm_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Capsule CRM request failed' }
        }
      },
    },
    create_party: {
      name: 'Create Party',
      description: 'Create a new party. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = capsule_crm_token(ctx)
        if (!token) return { data: null, error: 'Capsule CRM API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Capsule CRM base URL is required' }
        const url = `${baseUrl}/api/v2/parties`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: capsule_crm_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: capsule_crm_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Capsule CRM request failed' }
        }
      },
    },
    list_opportunities: {
      name: 'List Opportunities',
      description: 'List opportunities in Capsule',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = capsule_crm_token(ctx)
        if (!token) return { data: null, error: 'Capsule CRM API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Capsule CRM base URL is required' }
        const url = `${baseUrl}/api/v2/opportunities`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: capsule_crm_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: capsule_crm_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Capsule CRM request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_parties` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await capsule_crmConnector.operations.list_parties.execute(ctx, {})
      if (result.error) { recordProbeFailure('capsule_crm', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('capsule_crm', probeError); return false }
  },
}

export default capsule_crmConnector
