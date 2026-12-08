import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Cloudflare connector: zones, DNS records and cache purge with an API token (Bearer).
 * Create a token at dash.cloudflare.com > My Profile > API Tokens with the narrowest permissions
 * (Zone: Read, DNS: Edit, Cache Purge: Purge) limited to the zones you want.
 * API: https://developers.cloudflare.com/api/
 */
const BASE = 'https://api.cloudflare.com/client/v4'
const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA']

function token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || ctx.auth.token || '')
}

function cfId(input: Record<string, unknown>, field: string): string | null {
  const value = String(input[field] ?? '').trim()
  return /^[a-f0-9]{32}$/i.test(value) ? value : null
}

function cfError(data: unknown, status: number): string {
  const errors = (data as { errors?: { message?: unknown }[] } | null)?.errors
  const first = Array.isArray(errors) ? errors[0]?.message : undefined
  return typeof first === 'string' && first ? first : `Cloudflare API error ${status}`
}

async function call(
  ctx: ConnectorContext,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<ConnectorResponse> {
  const apiToken = token(ctx)
  if (!apiToken) return { data: null, error: 'Cloudflare API token is required' }
  try {
    const response = await fetchWithoutRedirects(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiToken}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    const success = (data as { success?: unknown } | null)?.success
    if (!response.ok || success === false) {
      return { data, error: cfError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    return { data: (data as { result?: unknown } | null)?.result ?? data }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Cloudflare request failed' }
  }
}

/** Only the fields a DNS record may carry, validated. */
function recordFields(input: Record<string, unknown>, requireAll: boolean): { fields: Record<string, unknown>; error?: string } {
  const fields: Record<string, unknown> = {}
  if (input.type !== undefined && input.type !== '') {
    const type = String(input.type).toUpperCase()
    if (!DNS_TYPES.includes(type)) return { fields, error: `type must be one of ${DNS_TYPES.join(', ')}` }
    fields.type = type
  }
  if (input.name !== undefined && input.name !== '') {
    const name = String(input.name).trim()
    if (!name || name.length > 255 || /\s/.test(name)) return { fields, error: 'name must be a host name such as www or www.example.com' }
    fields.name = name
  }
  if (input.content !== undefined && input.content !== '') {
    const content = String(input.content)
    if (!content || content.length > 2048) return { fields, error: 'content must be 1-2048 characters' }
    fields.content = content
  }
  if (input.ttl !== undefined && input.ttl !== '') {
    const ttl = Number(input.ttl)
    if (!Number.isInteger(ttl) || (ttl !== 1 && (ttl < 60 || ttl > 86400))) return { fields, error: 'ttl must be 1 (automatic) or between 60 and 86400 seconds' }
    fields.ttl = ttl
  }
  if (input.proxied !== undefined && input.proxied !== '') fields.proxied = input.proxied === true || input.proxied === 'true'
  if (input.priority !== undefined && input.priority !== '') {
    const priority = Number(input.priority)
    if (!Number.isInteger(priority) || priority < 0 || priority > 65535) return { fields, error: 'priority must be a whole number from 0 to 65535' }
    fields.priority = priority
  }
  if (typeof input.comment === 'string') fields.comment = input.comment.slice(0, 100)
  if (requireAll && (!fields.type || !fields.name || !fields.content)) return { fields, error: 'type, name and content are required' }
  return { fields }
}

const cloudflareConnector: ConnectorDefinition = {
  key: 'cloudflare',
  name: 'Cloudflare',
  operations: {
    list_zones: {
      name: 'List Zones',
      description: 'List the domains (zones) the token can see',
      async execute(ctx, input) {
        const query = new URLSearchParams({ per_page: String(clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 50 })) })
        if (typeof input.name === 'string' && input.name.trim()) query.set('name', input.name.trim().slice(0, 255))
        const result = await call(ctx, 'GET', `/zones?${query}`)
        return result.error ? result : { data: { zones: Array.isArray(result.data) ? result.data : [] } }
      },
    },
    list_dns_records: {
      name: 'List DNS Records',
      description: 'List the DNS records of a zone',
      async execute(ctx, input) {
        const zone = cfId(input, 'zone_id')
        if (!zone) return { data: null, error: 'zone_id (32 hex characters, from List Zones) is required' }
        const query = new URLSearchParams({ per_page: String(clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })) })
        if (input.type) {
          const type = String(input.type).toUpperCase()
          if (!DNS_TYPES.includes(type)) return { data: null, error: `type must be one of ${DNS_TYPES.join(', ')}` }
          query.set('type', type)
        }
        if (typeof input.name === 'string' && input.name.trim()) query.set('name', input.name.trim().slice(0, 255))
        const result = await call(ctx, 'GET', `/zones/${zone}/dns_records?${query}`)
        return result.error ? result : { data: { records: Array.isArray(result.data) ? result.data : [] } }
      },
    },
    create_dns_record: {
      name: 'Create DNS Record',
      description: 'Add a DNS record to a zone. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const zone = cfId(input, 'zone_id')
        if (!zone) return { data: null, error: 'zone_id (32 hex characters, from List Zones) is required' }
        const { fields, error } = recordFields(input, true)
        if (error) return { data: null, error }
        const result = await call(ctx, 'POST', `/zones/${zone}/dns_records`, fields)
        return result.error ? result : { data: { record: result.data } }
      },
    },
    update_dns_record: {
      name: 'Update DNS Record',
      description: 'Change a DNS record. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const zone = cfId(input, 'zone_id')
        const record = cfId(input, 'record_id')
        if (!zone || !record) return { data: null, error: 'zone_id and record_id (32 hex characters each, from List DNS Records) are required' }
        const { fields, error } = recordFields(input, false)
        if (error) return { data: null, error }
        if (Object.keys(fields).length === 0) return { data: null, error: 'Give at least one field to change' }
        const result = await call(ctx, 'PATCH', `/zones/${zone}/dns_records/${record}`, fields)
        return result.error ? result : { data: { record: result.data } }
      },
    },
    delete_dns_record: {
      name: 'Delete DNS Record',
      description: 'Remove a DNS record. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const zone = cfId(input, 'zone_id')
        const record = cfId(input, 'record_id')
        if (!zone || !record) return { data: null, error: 'zone_id and record_id (32 hex characters each, from List DNS Records) are required' }
        const result = await call(ctx, 'DELETE', `/zones/${zone}/dns_records/${record}`)
        return result.error ? result : { data: { deleted: true, id: record } }
      },
    },
    delete_cached_files: {
      name: 'Purge Cache',
      description: 'Purge cached files for a zone: either a list of file URLs (up to 30) or everything (purge_everything must be true). Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const zone = cfId(input, 'zone_id')
        if (!zone) return { data: null, error: 'zone_id (32 hex characters, from List Zones) is required' }
        const everything = input.purge_everything === true || input.purge_everything === 'true'
        const rawFiles = Array.isArray(input.files) ? input.files : String(input.files ?? '').split(/[\n,]+/)
        const files = rawFiles.map(value => String(value).trim()).filter(Boolean)
        if (everything && files.length > 0) return { data: null, error: 'Give either files or purge_everything, not both' }
        if (!everything && files.length === 0) return { data: null, error: 'Give the file URLs to purge, or set purge_everything to true' }
        if (files.length > 30) return { data: null, error: 'At most 30 files per purge' }
        if (files.some(file => !/^https?:\/\/\S+$/i.test(file))) return { data: null, error: 'Each file must be a full URL starting with http:// or https://' }
        return call(ctx, 'POST', `/zones/${zone}/purge_cache`, everything ? { purge_everything: true } : { files })
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiToken = token(ctx)
    if (!apiToken) return false
    try {
      const response = await fetchWithoutRedirects(`${BASE}/zones?per_page=1`, {
        headers: { Authorization: `Bearer ${apiToken}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('cloudflare', probeError); return false }
  },
}

export default cloudflareConnector
