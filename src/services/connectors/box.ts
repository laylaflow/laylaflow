import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Box connector — uses OAuth2 access token (Bearer) or a developer token.
 * API: https://developer.box.com/reference/
 */
const BOX_BASE = 'https://api.box.com/2.0'

const boxConnector: ConnectorDefinition = {
  key: 'box',
  name: 'Box',
  operations: {
    list_files: {
      name: 'List Files',
      description: 'List files in a Box folder',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Box OAuth access token is required' }
        const folderId = String(input.folder_id || '0')
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        try {
          const response = await fetchWithoutRedirects(`${BOX_BASE}/folders/${encodeURIComponent(folderId)}/items?limit=${limit}&fields=name,size,modified_at,sha1`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Box API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { files: (data as Record<string, unknown>).entries || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Box request failed' } }
      },
    },
    get_file: {
      name: 'Get File Metadata',
      description: 'Get Box file metadata by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Box OAuth access token is required' }
        const fileId = String(input.file_id || '')
        if (!fileId) return { data: null, error: 'file_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BOX_BASE}/files/${encodeURIComponent(fileId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Box API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { file: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Box request failed' } }
      },
    },
    download_file: {
      name: 'Download File',
      description: 'Download the binary content of a Box file',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Box OAuth access token is required' }
        const fileId = String(input.file_id || '')
        if (!fileId) return { data: null, error: 'file_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BOX_BASE}/files/${encodeURIComponent(fileId)}/content`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          if (!response.ok) return { data: null, error: `Box API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const text = await response.text()
          return { data: { content: text, contentType: response.headers.get('content-type') || 'application/octet-stream', size: text.length } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Box request failed' } }
      },
    },
    create_folder: {
      name: 'Create Folder',
      description: 'Create a new Box folder. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Box OAuth access token is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const parent = String(input.parent_folder_id || '0')
        try {
          const response = await fetchWithoutRedirects(`${BOX_BASE}/folders`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ name, parent: { id: parent } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Box API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { id: (data as Record<string, unknown>).id, folder: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Box request failed' } }
      },
    },
    upload_file: {
      name: 'Upload File',
      description: 'Upload a small text file to Box. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Box OAuth access token is required' }
        const filename = String(input.filename || '')
        if (!filename) return { data: null, error: 'filename is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const parent = String(input.parent_folder_id || '0')
        try {
          const attrs = JSON.stringify({ name: filename, parent: { id: parent } })
          const formData = `--boundary123\r\nContent-Disposition: form-data; name="attributes"\r\n\r\n${attrs}\r\n--boundary123\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--boundary123--\r\n`
          const response = await fetchWithoutRedirects('https://upload.box.com/api/2.0/files/content', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data; boundary=boundary123', Accept: 'application/json' },
            body: formData,
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Box API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { file: Array.isArray((data as Record<string, unknown>).entries) ? ((data as Record<string, unknown>).entries as unknown[])[0] : data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Box request failed' } }
      },
    },
    share_file: {
      name: 'Share File',
      description: 'Create a shared link for a Box file. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Box OAuth access token is required' }
        const fileId = String(input.file_id || '')
        if (!fileId) return { data: null, error: 'file_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BOX_BASE}/files/${encodeURIComponent(fileId)}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ shared_link: { access: 'open' } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Box API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { shared_link: (data as Record<string, unknown>).shared_link, file: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Box request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${BOX_BASE}/users/me`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('box', probeError); return false }
  },
}

export default boxConnector
