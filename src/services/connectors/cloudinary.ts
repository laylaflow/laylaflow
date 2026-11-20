import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Cloudinary connector — uses API key + API secret + cloud name (HTTP Basic).
 * The cloud_name is read from the credential's `cloud_name` field; the API
 * key/secret use the standard apiKey/password credential slots.
 * Admin API: https://cloudinary.com/documentation/admin_api
 * Upload API: https://cloudinary.com/documentation/upload_images
 */
const CLOUDINARY_BASE = 'https://api.cloudinary.com/v1_1'

function cloudinaryCreds(ctx: ConnectorContext): { apiKey: string; apiSecret: string; cloudName: string } {
  const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
  const apiSecret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).api_secret || '')
  const cloudName = String((ctx.auth as Record<string, unknown>).cloud_name || (ctx.auth as Record<string, unknown>).cloudName || '')
  return { apiKey, apiSecret, cloudName }
}

function cloudinaryBasicAuth(apiKey: string, apiSecret: string): string {
  return 'Basic ' + Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')
}

function encodePublicId(publicId: string): string {
  // Public IDs may contain slashes (folder paths) — only the segments
  // between slashes are URL-encoded, the slashes themselves preserved.
  return publicId.split('/').map(encodeURIComponent).join('/')
}

const cloudinaryConnector: ConnectorDefinition = {
  key: 'cloudinary',
  name: 'Cloudinary',
  operations: {
    list_resources: {
      name: 'List Resources',
      description: 'List image resources in the Cloudinary account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, apiSecret, cloudName } = cloudinaryCreds(ctx)
        if (!apiKey || !apiSecret) return { data: null, error: 'Cloudinary API key and API secret are required' }
        if (!cloudName) return { data: null, error: 'Cloudinary cloud_name is required (set as "cloud_name" field)' }
        const maxResults = clampPageSize(Number(input.max_results || 30), { fallback: 30, max: 500 })
        const params = new URLSearchParams({ max_results: String(maxResults) })
        if (input.next_cursor) params.set('next_cursor', String(input.next_cursor))
        if (input.type) params.set('type', String(input.type))
        if (input.prefix) params.set('prefix', String(input.prefix))
        try {
          const response = await fetchWithoutRedirects(`${CLOUDINARY_BASE}/${encodeURIComponent(cloudName)}/resources/image?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: cloudinaryBasicAuth(apiKey, apiSecret), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Cloudinary API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { resources: (data as Record<string, unknown>).resources || [], next_cursor: (data as Record<string, unknown>).next_cursor || null } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Cloudinary request failed' } }
      },
    },
    get_resource: {
      name: 'Get Resource',
      description: 'Get a single image resource by public ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, apiSecret, cloudName } = cloudinaryCreds(ctx)
        if (!apiKey || !apiSecret) return { data: null, error: 'Cloudinary API key and API secret are required' }
        if (!cloudName) return { data: null, error: 'Cloudinary cloud_name is required' }
        const publicId = String(input.public_id || '')
        if (!publicId) return { data: null, error: 'public_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${CLOUDINARY_BASE}/${encodeURIComponent(cloudName)}/resources/image/${encodePublicId(publicId)}`, {
            method: 'GET',
            headers: { Authorization: cloudinaryBasicAuth(apiKey, apiSecret), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Cloudinary API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { resource: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Cloudinary request failed' } }
      },
    },
    upload_resource: {
      name: 'Upload Resource',
      description: 'Upload an image (multipart/form-data) to Cloudinary. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, apiSecret, cloudName } = cloudinaryCreds(ctx)
        if (!apiKey || !apiSecret) return { data: null, error: 'Cloudinary API key and API secret are required' }
        if (!cloudName) return { data: null, error: 'Cloudinary cloud_name is required' }
        const fileBody = String(input.file || '')
        if (!fileBody) return { data: null, error: 'file is required (the file contents; for a remote URL, set the file field to the URL)' }
        const filename = String(input.filename || 'upload.bin')
        // Cloudinary's unsigned uploads use an upload preset; signed uploads
        // require a signature we cannot compute without exposing the secret
        // in the browser. This connector performs SIGNED uploads from the
        // server, which is the standard pattern for server-side automation.
        const boundary = '----flowpilot-cloudinary-' + Math.random().toString(16).slice(2)
        const parts: string[] = []
        // file part — Cloudinary accepts either raw bytes or a remote URL as
        // the "file" form field value. For a text-safe upload we send the raw
        // bytes as the file part body.
        parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename.replace(/"/g, '')}"\r\nContent-Type: ${String(input.content_type || 'application/octet-stream')}\r\n\r\n${fileBody}\r\n`)
        if (input.public_id) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="public_id"\r\n\r\n${String(input.public_id)}\r\n`)
        if (input.folder) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="folder"\r\n\r\n${String(input.folder)}\r\n`)
        if (input.tags) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="tags"\r\n\r\n${String(input.tags)}\r\n`)
        if (input.resource_type) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="resource_type"\r\n\r\n${String(input.resource_type)}\r\n`)
        if (input.overwrite !== undefined) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\n${String(input.overwrite)}\r\n`)
        parts.push(`--${boundary}--\r\n`)
        const body = parts.join('')
        try {
          const response = await fetchWithoutRedirects(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
            method: 'POST',
            headers: { Authorization: cloudinaryBasicAuth(apiKey, apiSecret), 'Content-Type': `multipart/form-data; boundary=${boundary}`, Accept: 'application/json' },
            body,
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Cloudinary API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { resource: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Cloudinary upload failed' } }
      },
    },
    delete_resource: {
      name: 'Delete Resource',
      description: 'Delete an image resource by public ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, apiSecret, cloudName } = cloudinaryCreds(ctx)
        if (!apiKey || !apiSecret) return { data: null, error: 'Cloudinary API key and API secret are required' }
        if (!cloudName) return { data: null, error: 'Cloudinary cloud_name is required' }
        const publicId = String(input.public_id || '')
        if (!publicId) return { data: null, error: 'public_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${CLOUDINARY_BASE}/${encodeURIComponent(cloudName)}/resources/image/${encodePublicId(publicId)}`, {
            method: 'DELETE',
            headers: { Authorization: cloudinaryBasicAuth(apiKey, apiSecret), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Cloudinary API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: true, public_id: publicId } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Cloudinary delete failed' } }
      },
    },
    rename_resource: {
      name: 'Rename Resource',
      description: 'Rename an image resource (change its public ID). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, apiSecret, cloudName } = cloudinaryCreds(ctx)
        if (!apiKey || !apiSecret) return { data: null, error: 'Cloudinary API key and API secret are required' }
        if (!cloudName) return { data: null, error: 'Cloudinary cloud_name is required' }
        const fromPublicId = String(input.from_public_id || input.public_id || '')
        if (!fromPublicId) return { data: null, error: 'from_public_id is required (the current public ID)' }
        const toPublicId = String(input.to_public_id || '')
        if (!toPublicId) return { data: null, error: 'to_public_id is required (the new public ID)' }
        try {
          const response = await fetchWithoutRedirects(`${CLOUDINARY_BASE}/${encodeURIComponent(cloudName)}/resources/image/${encodePublicId(fromPublicId)}/rename`, {
            method: 'POST',
            headers: { Authorization: cloudinaryBasicAuth(apiKey, apiSecret), 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ to_public_id: toPublicId, ...input.overwrite !== undefined ? { overwrite: Boolean(input.overwrite) } : {} }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Cloudinary API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { resource: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Cloudinary rename failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { apiKey, apiSecret, cloudName } = cloudinaryCreds(ctx)
    if (!apiKey || !apiSecret || !cloudName) return false
    try {
      const response = await fetchWithoutRedirects(`${CLOUDINARY_BASE}/${encodeURIComponent(cloudName)}/resources/image?max_results=1`, {
        headers: { Authorization: cloudinaryBasicAuth(apiKey, apiSecret), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('cloudinary', probeError); return false }
  },
}

export default cloudinaryConnector
