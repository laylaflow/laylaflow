import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Google Drive connector — uses OAuth2 access tokens.
 * Drive API shares the Google OAuth client with Gmail/Sheets/Calendar.
 * API: https://developers.google.com/drive/api/guides/about-sdk
 */
const googleDriveConnector: ConnectorDefinition = {
  key: 'google_drive',
  name: 'Google Drive',
  operations: {
    list_files: {
      name: 'List Files',
      description: 'List files in the user\'s Google Drive',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const pageSize = clampPageSize(Number(input.page_size || 50), { fallback: 50, max: 1000 })
        const q = input.q ? `&q=${encodeURIComponent(String(input.q))}` : ''
        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/drive/v3/files?pageSize=${pageSize}${q}&fields=files(id,name,mimeType,modifiedTime,size,webViewLink)`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Google Drive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { files: (data as Record<string, unknown>).files || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Google Drive request failed' } }
      },
    },
    get_file: {
      name: 'Get File Metadata',
      description: 'Get metadata for a single file by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const fileId = String(input.file_id || '')
        if (!fileId) return { data: null, error: 'file_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,webViewLink,parents`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Google Drive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { file: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Google Drive request failed' } }
      },
    },
    download_file: {
      name: 'Download File Content',
      description: 'Download the binary content of a file (alt=media)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const fileId = String(input.file_id || '')
        if (!fileId) return { data: null, error: 'file_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({}))
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Google Drive API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const text = await response.text()
          return { data: { content: text, contentType: response.headers.get('content-type') || 'application/octet-stream', size: text.length } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Google Drive request failed' } }
      },
    },
    create_folder: {
      name: 'Create Folder',
      description: 'Create a new folder in Google Drive. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name, mimeType: 'application/vnd.google-apps.folder' }
        if (input.parent_id) body.parents = [String(input.parent_id)]
        try {
          const response = await fetchWithoutRedirects('https://www.googleapis.com/drive/v3/files', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Google Drive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { id: (data as Record<string, unknown>).id, file: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Google Drive request failed' } }
      },
    },
    share_file: {
      name: 'Share File',
      description: 'Create a permission (share) for a file. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Google OAuth access token is required' }
        const fileId = String(input.file_id || '')
        if (!fileId) return { data: null, error: 'file_id is required' }
        const role = String(input.role || 'reader')
        const type = String(input.type || 'anyone')
        const body: Record<string, unknown> = { role, type }
        if (input.email_address) body.emailAddress = String(input.email_address)
        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.error; const errMsg = typeof errors === 'object' && errors !== null ? String((errors as Record<string, unknown>).message || '') : ''; if (!response.ok) return { data, error: errMsg || `Google Drive API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { permission: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Google Drive request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://www.googleapis.com/drive/v3/files?pageSize=1', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('google_drive', probeError); return false }
  },
}

export default googleDriveConnector
