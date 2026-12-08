import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { clampPageSize } from './pagination'

/**
 * Google Slides connector. Uses a Google OAuth access token. API: https://developers.google.com/slides/api/
 */
const BASE = 'https://slides.googleapis.com/v1'

function google_slides_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function google_slides_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function google_slides_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Google Slides API error ${status}`
}

const google_slidesConnector: ConnectorDefinition = {
  key: 'google_slides',
  name: 'Google Slides',
  operations: {
    get_presentation: {
      name: 'Get Presentation',
      description: 'Get a presentation by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = google_slides_token(ctx)
        if (!token) return { data: null, error: 'Google Slides API key is required' }
        const url = `${BASE}/presentations/${String(input.presentation_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: google_slides_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: google_slides_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Slides request failed' }
        }
      },
    },
    list_presentations: {
      name: 'List Presentations',
      description: 'List presentations (via Drive API)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = google_slides_token(ctx)
        if (!token) return { data: null, error: 'Google Slides API key is required' }
        // The Docs/Slides APIs have no list call; listing goes through the Drive API (needs a Drive read scope).
        const pageSize = clampPageSize(input.page_size, { fallback: 50, max: 100 })
        const url = `https://www.googleapis.com/drive/v3/files?pageSize=${pageSize}&q=${encodeURIComponent("mimeType='application/vnd.google-apps.presentation' and trashed=false")}&fields=${encodeURIComponent('nextPageToken,files(id,name,modifiedTime,webViewLink)')}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: google_slides_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: google_slides_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Slides request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_presentations` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await google_slidesConnector.operations.list_presentations.execute(ctx, {})
      if (result.error) { recordProbeFailure('google_slides', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('google_slides', probeError); return false }
  },
}

export default google_slidesConnector
