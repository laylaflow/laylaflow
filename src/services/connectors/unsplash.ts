import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Unsplash stock photo connector. Uses an API access key. API: https://unsplash.com/developers
 */
const BASE = 'https://api.unsplash.com'

function unsplash_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function unsplash_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function unsplash_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Unsplash API error ${status}`
}

const unsplashConnector: ConnectorDefinition = {
  key: 'unsplash',
  name: 'Unsplash',
  operations: {
    search_photos: {
      name: 'Search Photos',
      description: 'Search photos on Unsplash',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = unsplash_token(ctx)
        if (!token) return { data: null, error: 'Unsplash API key is required' }
        const url = `${BASE}/search/photos`
        try {
          const response = await fetchWithoutRedirects(url, { method: 'GET', headers: unsplash_headers(token), signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: unsplash_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Unsplash request failed' }
        }
      },
    },
    get_photo: {
      name: 'Get Photo',
      description: 'Get a photo by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = unsplash_token(ctx)
        if (!token) return { data: null, error: 'Unsplash API key is required' }
        const url = `${BASE}/photos/${String(input.photo_id)}`
        try {
          const response = await fetchWithoutRedirects(url, { method: 'GET', headers: unsplash_headers(token), signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: unsplash_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Unsplash request failed' }
        }
      },
    },
    list_collections: {
      name: 'List Collections',
      description: 'List featured collections',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = unsplash_token(ctx)
        if (!token) return { data: null, error: 'Unsplash API key is required' }
        const url = `${BASE}/collections`
        try {
          const response = await fetchWithoutRedirects(url, { method: 'GET', headers: unsplash_headers(token), signal: ctx.signal ?? AbortSignal.timeout(30000) })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: unsplash_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Unsplash request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_collections` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await unsplashConnector.operations.list_collections.execute(ctx, {})
      if (result.error) { recordProbeFailure('unsplash', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('unsplash', probeError); return false }
  },
}

export default unsplashConnector
