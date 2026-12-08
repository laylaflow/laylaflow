import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Etsy connector — uses an API key (OAuth token). API: https://developers.etsy.com/
 */
const BASE = 'https://openapi.etsy.com/v3'

function etsy_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function etsy_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function etsy_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Etsy API error ${status}`
}

const etsyConnector: ConnectorDefinition = {
  key: 'etsy',
  name: 'Etsy',
  operations: {
    list_receipts: {
      name: 'List Receipts',
      description: 'List receipts (orders) for a shop',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = etsy_token(ctx)
        if (!token) return { data: null, error: 'Etsy API key is required' }
        const url = `${BASE}/application/shops/${String(input.shop_id)}/receipts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: etsy_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: etsy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Etsy request failed' }
        }
      },
    },
    get_receipt: {
      name: 'Get Receipt',
      description: 'Get details of a specific receipt',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = etsy_token(ctx)
        if (!token) return { data: null, error: 'Etsy API key is required' }
        const url = `${BASE}/application/shops/${String(input.shop_id)}/receipts/${String(input.receipt_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: etsy_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: etsy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Etsy request failed' }
        }
      },
    },
    list_listings: {
      name: 'List Listings',
      description: 'List active listings for a shop',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = etsy_token(ctx)
        if (!token) return { data: null, error: 'Etsy API key is required' }
        const url = `${BASE}/application/shops/${String(input.shop_id)}/listings/active`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: etsy_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: etsy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Etsy request failed' }
        }
      },
    },
  },

  // Etsy's documented key-check endpoint takes no shop id, so the probe needs no extra input.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = etsy_token(ctx)
    if (!token) { recordProbeFailure('etsy', 'Etsy API key is required'); return false }
    try {
      const response = await fetchWithoutRedirects(`${BASE}/application/openapi-ping`, {
        method: 'GET',
        headers: etsy_headers(token),
        signal: ctx.signal ?? AbortSignal.timeout(30000),
      })
      if (!response.ok) { recordProbeFailure('etsy', `Etsy API error ${response.status}`); return false }
      return true
    } catch (probeError) { recordProbeFailure('etsy', probeError); return false }
  },
}

export default etsyConnector
