import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Vimeo video connector. Uses an OAuth access token. API: https://developer.vimeo.com/
 */
const BASE = 'https://api.vimeo.com'

function vimeo_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function vimeo_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function vimeo_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Vimeo API error ${status}`
}

const vimeoConnector: ConnectorDefinition = {
  key: 'vimeo',
  name: 'Vimeo',
  operations: {
    list_videos: {
      name: 'List Videos',
      description: 'List videos for the user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/me/videos`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: vimeo_headers(vimeo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: vimeo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Vimeo request failed' }
        }
      },
    },
    get_video: {
      name: 'Get Video',
      description: 'Get a video by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/videos/${String(input.video_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: vimeo_headers(vimeo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: vimeo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Vimeo request failed' }
        }
      },
    },
    upload_video: {
      name: 'Upload Video',
      description: 'Upload a video. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/me/videos`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: vimeo_headers(vimeo_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: vimeo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Vimeo request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_videos` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await vimeoConnector.operations.list_videos.execute(ctx, {})
      if (result.error) { recordProbeFailure('vimeo', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('vimeo', probeError); return false }
  },
}

export default vimeoConnector
