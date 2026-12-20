import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Dropbox workflow connector — lets a LaylaFlow workflow upload files to
 * and list files in the customer's Dropbox (used in #140 — email
 * attachment auto-sorter to Google Drive/Dropbox).
 *
 * Auth: OAuth2 refresh-token flow. The customer stores their Dropbox app
 * credentials (client_id, client_secret, refresh_token) on the connector
 * credential; the connector refreshes the access token on every call.
 * API: https://www.dropbox.com/developers/documentation/http/documentation
 *
 * Operations cover the 150-template library's needs: upload_file,
 * list_folder, get_file_metadata, create_shared_link.
 *
 * NOTE: Dropbox uses two endpoints — the content API (content.dropboxapi.com)
 * for file upload and the regular API (api.dropboxapi.com) for metadata.
 * The access token is refreshed via api.dropboxapi.com/oauth2/token.
 */
const dropboxConnector: ConnectorDefinition = {
  key: 'dropbox',
  name: 'Dropbox',
  operations: {
    upload_file: {
      name: 'Upload File',
      description: 'Upload a file to the customer\'s Dropbox. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshDropboxToken(ctx)
        if (typeof token !== 'string') return token
        const path = String(input.path || '')
        if (!path) return { data: null, error: 'path (the Dropbox destination path, e.g. /LaylaFlow/invoice.pdf) is required' }
        const content = input.content
        if (content === undefined || content === null) return { data: null, error: 'content (the file content as a string, buffer, or Blob) is required' }

        try {
          const response = await fetchWithoutRedirects('https://content.dropboxapi.com/2/files/upload', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Dropbox-API-Arg': JSON.stringify({ path: String(path), mode: 'overwrite', autorename: false, mute: true }),
              'Content-Type': 'application/octet-stream',
            },
            body: typeof content === 'string' ? content : content as BodyInit,
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_summary as string || (data as Record<string, unknown>)?.message as string || `Dropbox API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Dropbox request failed' }
        }
      },
    },
    list_folder: {
      name: 'List Folder',
      description: 'List the contents of a Dropbox folder',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshDropboxToken(ctx)
        if (typeof token !== 'string') return token
        const path = String(input.path || '')
        const body: Record<string, unknown> = { path: path || '' }
        if (input.recursive) body.recursive = Boolean(input.recursive)
        if (input.limit) body.limit = clampPageSize(input.limit, { fallback: 2000, max: 2000 })

        try {
          const response = await fetchWithoutRedirects('https://api.dropboxapi.com/2/files/list_folder', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_summary as string || (data as Record<string, unknown>)?.message as string || `Dropbox API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { entries: (data as Record<string, unknown>).entries || [], has_more: (data as Record<string, unknown>).has_more } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Dropbox request failed' }
        }
      },
    },
    get_file_metadata: {
      name: 'Get File Metadata',
      description: 'Get metadata for a single Dropbox file or folder',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshDropboxToken(ctx)
        if (typeof token !== 'string') return token
        const path = String(input.path || '')
        if (!path) return { data: null, error: 'path is required' }

        try {
          const response = await fetchWithoutRedirects('https://api.dropboxapi.com/2/files/get_metadata', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ path: String(path) }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_summary as string || (data as Record<string, unknown>)?.message as string || `Dropbox API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Dropbox request failed' }
        }
      },
    },
    create_shared_link: {
      name: 'Create Shared Link',
      description: 'Create a shared link for a Dropbox file or folder. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshDropboxToken(ctx)
        if (typeof token !== 'string') return token
        const path = String(input.path || '')
        if (!path) return { data: null, error: 'path is required' }

        const body: Record<string, unknown> = { path: String(path) }
        if (input.short_url) body.short_url = Boolean(input.short_url)

        try {
          const response = await fetchWithoutRedirects('https://api.dropboxapi.com/2/sharing/create_shared_link_with_settings', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_summary as string || (data as Record<string, unknown>)?.message as string || `Dropbox API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Dropbox request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await refreshDropboxToken(ctx)
    if (typeof token !== 'string') return false
    try {
      const response = await fetchWithoutRedirects('https://api.dropboxapi.com/2/users/get_current_account', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('dropbox', probeError)
      return false
    }
  },
}

export async function refreshDropboxToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || '')
  const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || '')
  const refreshToken = String((ctx.auth as Record<string, unknown>).refreshToken || (ctx.auth as Record<string, unknown>).refresh_token || '')
  if (!clientId || !clientSecret || !refreshToken) {
    return { data: null, error: 'Dropbox OAuth credentials are required (clientId, clientSecret, refreshToken — store them on the credential)' }
  }
  try {
    const response = await fetchWithoutRedirects('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string
      return { data: null, error: msg || `Dropbox OAuth error ${response.status}` }
    }
    const accessToken = (data as Record<string, unknown>).access_token
    return typeof accessToken === 'string' ? accessToken : { data: null, error: 'Dropbox OAuth did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Dropbox OAuth request failed' }
  }
}

export default dropboxConnector
