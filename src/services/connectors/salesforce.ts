import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

const SALESFORCE_HOST = /(^|\.)(salesforce\.com|force\.com|cloudforce\.com|salesforce\.mil|force\.mil)$/i

/**
 * The customer's own org URL, saved on the credential when they connect (Salesforce returns `instance_url` with the
 * token). Only an https Salesforce-owned host is accepted, because the access token is sent to it. Null when the
 * credential has none or it is not a Salesforce host.
 */
export function salesforceCredentialInstanceUrl(ctx: ConnectorContext): string | null {
  const auth = ctx.auth as Record<string, unknown>
  const raw = auth.instance_url ?? auth.instanceUrl
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !SALESFORCE_HOST.test(url.hostname)) return null
    return url.origin
  } catch {
    return null
  }
}

/** Org URL for REST calls: the credential's own, then the single-org env var, then the login host. */
export function salesforceInstanceUrl(ctx: ConnectorContext): string {
  return salesforceCredentialInstanceUrl(ctx) || ctx.env.SALESFORCE_INSTANCE_URL || 'https://login.salesforce.com'
}

/**
 * Salesforce connector — OAuth2 required (JWT bearer or authorization code flow).
 * REST API: https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/intro_what_is_rest_api.htm
 */
const salesforceConnector: ConnectorDefinition = {
  key: 'salesforce',
  name: 'Salesforce',
  operations: {
    query: {
      name: 'SOQL Query',
      description: 'Execute a SOQL query',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        const instanceUrl = salesforceInstanceUrl(ctx)
        if (!token) return { data: null, error: 'Salesforce access token is required' }

        const { query, next_records_url } = input
        if (next_records_url !== undefined && next_records_url !== null && next_records_url !== '') {
          if (typeof next_records_url !== 'string' || !/^\/services\/data\/v59\.0\/query\/[A-Za-z0-9-]+$/.test(next_records_url)) {
            return { data: null, error: 'next_records_url must be a Salesforce query continuation path returned by a previous query' }
          }
        } else if (!query) {
          return { data: null, error: 'SOQL query is required when next_records_url is not provided' }
        }

        try {
          const queryUrl = typeof next_records_url === 'string' && next_records_url
            ? `${instanceUrl}${next_records_url}`
            : `${instanceUrl}/services/data/v59.0/query?q=${encodeURIComponent(String(query))}`
          const response = await fetchWithoutRedirects(
            queryUrl,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const raw = await readBoundedJson<unknown>(response)
          if (!response.ok) {
            const msgs = Array.isArray(raw)
              ? raw.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object').map(e => String(e.message || '')).filter(Boolean).join('; ')
              : ''
            return { data: raw, error: msgs || `Salesforce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
          const done = data.done === true
          const nextRecordsUrl = typeof data.nextRecordsUrl === 'string' && data.nextRecordsUrl
            ? data.nextRecordsUrl
            : undefined
          if (!done && (!nextRecordsUrl || !/^\/services\/data\/v59\.0\/query\/[A-Za-z0-9-]+$/.test(nextRecordsUrl))) {
            return { data: null, error: 'Salesforce returned an invalid query continuation URL' }
          }
          return {
            data: {
              records: Array.isArray(data.records) ? data.records : [],
              totalSize: data.totalSize,
              done,
              nextRecordsUrl,
              hasMore: !done,
            },
          }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Salesforce request failed' }
        }
      },
    },
    update_record: {
      name: 'Update Record',
      description: 'Update a Salesforce record. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        const instanceUrl = salesforceInstanceUrl(ctx)
        if (!token) return { data: null, error: 'Salesforce access token is required' }

        const { object_type, record_id, fields } = input
        if (!object_type || !record_id || !fields) {
          return { data: null, error: 'object_type, record_id, and fields are required' }
        }

        try {
          const response = await fetchWithoutRedirects(
            `${instanceUrl}/services/data/v59.0/sobjects/${object_type}/${record_id}`,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(fields),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({}))
            const msgs = Array.isArray(data) ? (data as Array<Record<string, unknown>>).map(e => e.message).join('; ') : (data as Record<string, unknown>)?.message
            return { data: null, error: String(msgs || response.status) }
          }
          return { data: { success: true, id: record_id } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Salesforce request failed' }
        }
      },
    },
    create_record: {
      name: 'Create Record',
      description: 'Create a new Salesforce record. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        const instanceUrl = salesforceInstanceUrl(ctx)
        if (!token) return { data: null, error: 'Salesforce access token is required' }

        const { object_type, fields } = input
        if (!object_type || !fields) return { data: null, error: 'object_type and fields are required' }

        try {
          const response = await fetchWithoutRedirects(
            `${instanceUrl}/services/data/v59.0/sobjects/${object_type}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(fields),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `Salesforce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { success: true, id: data.id } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Salesforce request failed' }
        }
      },
    },
    describe_object: {
      name: 'Describe Object',
      description: 'Get metadata about a Salesforce object',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        const instanceUrl = salesforceInstanceUrl(ctx)
        if (!token) return { data: null, error: 'Salesforce access token is required' }

        const { object_type } = input
        if (!object_type) return { data: null, error: 'object_type is required' }

        try {
          const response = await fetchWithoutRedirects(
            `${instanceUrl}/services/data/v59.0/sobjects/${object_type}/describe`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `Salesforce API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const fields = Array.isArray(data.fields) ? data.fields.map((item: unknown) => {
            const f = item && typeof item === 'object' ? item as Record<string, unknown> : {}
            return {
              name: f.name,
              label: f.label,
              type: f.type,
              required: f.nillable === false,
              picklistValues: f.picklistValues,
            }
          }) : []
          return { data: { name: data.name, label: data.label, fields } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Salesforce request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.accessToken) return false
    const instanceUrl = salesforceInstanceUrl(ctx)
    try {
      const response = await fetchWithoutRedirects(
        `${instanceUrl}/services/data/v59.0/sobjects/Account/describe`,
        { headers: { Authorization: `Bearer ${ctx.auth.accessToken}` }, signal: ctx.signal ?? AbortSignal.timeout(10000) },
      )
      return response.ok
    } catch (probeError) {
      recordProbeFailure('salesforce', probeError)
      return false
    }
  },
}

export default salesforceConnector
