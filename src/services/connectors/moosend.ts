import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Moosend email marketing connector. Uses an API key. API: https://docs.moosend.com/
 */
const BASE = 'https://api.moosend.com/v3'

function moosend_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function moosend_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function moosend_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Moosend API error ${status}`
}

const moosendConnector: ConnectorDefinition = {
  key: 'moosend',
  name: 'Moosend',
  operations: {
    list_mailing_lists: {
      name: 'List Mailing Lists',
      description: 'List mailing lists in Moosend',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = moosend_token(ctx)
        if (!token) return { data: null, error: 'Moosend API key is required' }
        const url = `${BASE}/lists.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: moosend_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: moosend_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Moosend request failed' }
        }
      },
    },
    get_mailing_list: {
      name: 'Get Mailing List',
      description: 'Get a mailing list by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = moosend_token(ctx)
        if (!token) return { data: null, error: 'Moosend API key is required' }
        const url = `${BASE}/lists/${String(input.mailing_list_id)}.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: moosend_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: moosend_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Moosend request failed' }
        }
      },
    },
    add_subscriber: {
      name: 'Add Subscriber',
      description: 'Add a subscriber to a list. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = moosend_token(ctx)
        if (!token) return { data: null, error: 'Moosend API key is required' }
        const url = `${BASE}/subscribers/${String(input.mailing_list_id)}/subscribe.json`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: moosend_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: moosend_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Moosend request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_mailing_lists` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await moosendConnector.operations.list_mailing_lists.execute(ctx, {})
      if (result.error) { recordProbeFailure('moosend', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('moosend', probeError); return false }
  },
}

export default moosendConnector
