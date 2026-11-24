import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * ShipStation shipping connector. Uses basic auth (API key + API secret). API: https://www.shipstation.com/developer-api/
 */
const BASE = 'https://ssapi.shipstation.com'

function shipstation_token(ctx: ConnectorContext): string {
  return String(ctx.auth.username || '')
}

function shipstation_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function shipstation_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `ShipStation API error ${status}`
}

const shipstationConnector: ConnectorDefinition = {
  key: 'shipstation',
  name: 'ShipStation',
  operations: {
    list_orders: {
      name: 'List Orders',
      description: 'List orders in ShipStation',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/orders`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: shipstation_headers(shipstation_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: shipstation_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'ShipStation request failed' }
        }
      },
    },
    get_order: {
      name: 'Get Order',
      description: 'Get an order by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/orders/${String(input.order_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: shipstation_headers(shipstation_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: shipstation_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'ShipStation request failed' }
        }
      },
    },
    list_shipments: {
      name: 'List Shipments',
      description: 'List shipments',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/shipments`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: shipstation_headers(shipstation_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: shipstation_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'ShipStation request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_orders` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await shipstationConnector.operations.list_orders.execute(ctx, {})
      if (result.error) { recordProbeFailure('shipstation', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('shipstation', probeError); return false }
  },
}

export default shipstationConnector
