import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Figma design connector. Uses a personal access token. API: https://www.figma.com/developers/api
 */
const BASE = 'https://api.figma.com/v1'

function figma_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

// An OAuth access token goes in Authorization: Bearer; a personal access token
// (stored as the API key) goes in X-Figma-Token. Bearer with a personal token is rejected.
function figma_headers(ctx: ConnectorContext, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const oauthToken = String(ctx.auth.accessToken || '')
  if (oauthToken) headers.Authorization = `Bearer ${oauthToken}`
  else {
    const personalToken = String(ctx.auth.apiKey || '')
    if (personalToken) headers['X-Figma-Token'] = personalToken
  }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function figma_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Figma API error ${status}`
}

const figmaConnector: ConnectorDefinition = {
  key: 'figma',
  name: 'Figma',
  operations: {
    get_file: {
      name: 'Get File',
      description: 'Get a Figma file by key',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/files/${String(input.file_key)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: figma_headers(ctx),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: figma_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Figma request failed' }
        }
      },
    },
    get_file_nodes: {
      name: 'Get File Nodes',
      description: 'Get specific nodes in a Figma file',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/files/${String(input.file_key)}/nodes`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: figma_headers(ctx),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: figma_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Figma request failed' }
        }
      },
    },
    get_images: {
      name: 'Get Images',
      description: 'Export Figma nodes as images',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/images/${String(input.file_key)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: figma_headers(ctx),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: figma_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Figma request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const headers = figma_headers(ctx)
    if (!headers.Authorization && !headers['X-Figma-Token']) { recordProbeFailure('figma', 'Figma token is required'); return false }
    try {
      const response = await fetchWithoutRedirects(`${BASE}/me`, {
        method: 'GET',
        headers,
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) { recordProbeFailure('figma', `Figma rejected the token (HTTP ${response.status})`); return false }
      return true
    } catch (probeError) { recordProbeFailure('figma', probeError); return false }
  },
}

export default figmaConnector
