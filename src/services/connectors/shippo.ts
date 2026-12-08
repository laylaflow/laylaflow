import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Shippo shipping API connector. Uses an OAuth access token. API: https://docs.goshippo.com/
 */
const BASE = 'https://api.goshippo.com'

function shippo_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function shippo_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function shippo_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Shippo API error ${status}`
}

const shippoConnector: ConnectorDefinition = {
  key: 'shippo',
  name: 'Shippo',
  operations: {
    list_shipments: {
      name: 'List Shipments',
      description: 'List shipments in Shippo',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shipments/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: shippo_headers(shippo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: shippo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shippo request failed' }
        }
      },
    },
    get_shipment: {
      name: 'Get Shipment',
      description: 'Get a shipment by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shipments/${String(input.shipment_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: shippo_headers(shippo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: shippo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shippo request failed' }
        }
      },
    },
    create_shipment: {
      name: 'Create Shipment',
      description: 'Create a shipment. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shipments/`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: shippo_headers(shippo_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: shippo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Shippo request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_shipments` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await shippoConnector.operations.list_shipments.execute(ctx, {})
      if (result.error) { recordProbeFailure('shippo', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('shippo', probeError); return false }
  },
}

export default shippoConnector
