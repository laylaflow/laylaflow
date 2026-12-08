import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { clampPageSize } from './pagination'

/**
 * Google Docs connector. Uses a Google OAuth access token. API: https://developers.google.com/docs/api/
 */
const BASE = 'https://docs.googleapis.com/v1'

function google_docs_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function google_docs_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function google_docs_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Google Docs API error ${status}`
}

const google_docsConnector: ConnectorDefinition = {
  key: 'google_docs',
  name: 'Google Docs',
  operations: {
    get_document: {
      name: 'Get Document',
      description: 'Get a document by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = google_docs_token(ctx)
        if (!token) return { data: null, error: 'Google Docs API key is required' }
        const url = `${BASE}/documents/${String(input.document_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: google_docs_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: google_docs_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Docs request failed' }
        }
      },
    },
    list_documents: {
      name: 'List Documents',
      description: 'List documents (via Drive API)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = google_docs_token(ctx)
        if (!token) return { data: null, error: 'Google Docs API key is required' }
        // The Docs/Slides APIs have no list call; listing goes through the Drive API (needs a Drive read scope).
        const pageSize = clampPageSize(input.page_size, { fallback: 50, max: 100 })
        const url = `https://www.googleapis.com/drive/v3/files?pageSize=${pageSize}&q=${encodeURIComponent("mimeType='application/vnd.google-apps.document' and trashed=false")}&fields=${encodeURIComponent('nextPageToken,files(id,name,modifiedTime,webViewLink)')}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: google_docs_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: google_docs_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Docs request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_documents` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await google_docsConnector.operations.list_documents.execute(ctx, {})
      if (result.error) { recordProbeFailure('google_docs', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('google_docs', probeError); return false }
  },
}

export default google_docsConnector
