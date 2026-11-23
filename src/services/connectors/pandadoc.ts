import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * PandaDoc connector — uses the API key in the `Authorization` header with
 * the `API-Key` prefix (i.e. `Authorization: API-Key {token}`).
 * API: https://developers.pandadoc.com/
 */
const PANDADOC_BASE = 'https://api.pandadoc.com'

function pandadocToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function pandadocHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `API-Key ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function pandadocError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.detail && typeof obj.detail === 'string') return obj.detail
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `PandaDoc API error ${status}`
}

const pandadocConnector: ConnectorDefinition = {
  key: 'pandadoc',
  name: 'PandaDoc',
  operations: {
    list_documents: {
      name: 'List Documents',
      description: 'List PandaDoc documents',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents?${params.toString()}`, {
            method: 'GET',
            headers: pandadocHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { documents: (data as Record<string, unknown>).results || [], next: (data as Record<string, unknown>).next, previous: (data as Record<string, unknown>).previous, count: (data as Record<string, unknown>).count } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
    get_document: {
      name: 'Get Document',
      description: 'Get a PandaDoc document by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const documentId = String(input.document_id || '')
        if (!documentId) return { data: null, error: 'document_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents/${encodeURIComponent(documentId)}`, {
            method: 'GET',
            headers: pandadocHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { document: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
    list_templates: {
      name: 'List Templates',
      description: 'List PandaDoc templates',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/templates?${params.toString()}`, {
            method: 'GET',
            headers: pandadocHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { templates: (data as Record<string, unknown>).results || [], next: (data as Record<string, unknown>).next, previous: (data as Record<string, unknown>).previous, count: (data as Record<string, unknown>).count } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
    create_document_from_template: {
      name: 'Create Document from Template',
      description: 'Create a PandaDoc document from a template. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const templateId = String(input.template_id || '')
        if (!templateId) return { data: null, error: 'template_id is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name, template_uuid: templateId }
        if (input.recipients && Array.isArray(input.recipients)) body.recipients = input.recipients
        if (input.tokens && Array.isArray(input.tokens)) body.tokens = input.tokens
        if (input.fields && typeof input.fields === 'object') body.fields = input.fields
        if (input.metadata && typeof input.metadata === 'object') body.metadata = input.metadata
        if (input.folder_id) body.folder_uuid = String(input.folder_id)
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents`, {
            method: 'POST',
            headers: pandadocHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { document: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
    send_document: {
      name: 'Send Document',
      description: 'Send a PandaDoc document for signature. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const documentId = String(input.document_id || '')
        if (!documentId) return { data: null, error: 'document_id is required' }
        const body: Record<string, unknown> = { silent: Boolean(input.silent) }
        if (input.subject) body.subject = String(input.subject)
        if (input.message) body.message = String(input.message)
        if (input.to && Array.isArray(input.to)) body.to = input.to
        if (input.from) body.from = input.from
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents/${encodeURIComponent(documentId)}/send`, {
            method: 'POST',
            headers: pandadocHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { document: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
    list_recipients: {
      name: 'List Recipients',
      description: 'List recipients of a PandaDoc document',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const documentId = String(input.document_id || '')
        if (!documentId) return { data: null, error: 'document_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents/${encodeURIComponent(documentId)}/recipients`, {
            method: 'GET',
            headers: pandadocHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { recipients: Array.isArray(data) ? data : (data as Record<string, unknown>).recipients || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
    create_document_link: {
      name: 'Create Document Link',
      description: 'Create a session link for a recipient to view and sign a PandaDoc document. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = pandadocToken(ctx)
        if (!token) return { data: null, error: 'PandaDoc API key is required' }
        const documentId = String(input.document_id || '')
        if (!documentId) return { data: null, error: 'document_id is required' }
        const recipientId = String(input.recipient_id || '')
        if (!recipientId) return { data: null, error: 'recipient_id is required' }
        const body: Record<string, unknown> = { recipient: recipientId }
        if (input.lifetime !== undefined) body.lifetime = Number(input.lifetime)
        if (input.from) body.from = String(input.from)
        if (input.to) body.to = String(input.to)
        if (input.email !== undefined) body.email = Boolean(input.email)
        try {
          const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents/${encodeURIComponent(documentId)}/session`, {
            method: 'POST',
            headers: pandadocHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: pandadocError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { session: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PandaDoc request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = pandadocToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${PANDADOC_BASE}/public/v1/documents?per_page=1`, {
        headers: pandadocHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('pandadoc', probeError); return false }
  },
}

export default pandadocConnector
