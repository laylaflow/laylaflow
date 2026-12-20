import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Wufoo forms connector. Uses an API key. API: https://wufoo.com/docs/api/
 */
const SUBDOMAIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/

/** The account's own API address; the subdomain is the first part of the Wufoo account URL (yourname.wufoo.com). */
function wufoo_base(ctx: ConnectorContext): string | null {
  const raw = String((ctx.auth as Record<string, unknown>).subdomain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.wufoo\.com.*$/, '')
  return SUBDOMAIN.test(raw) ? `https://${raw}.wufoo.com/api/v3` : null
}
const NO_SUBDOMAIN = 'Wufoo needs the account subdomain (the part before .wufoo.com) stored on the credential'

function wufoo_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function wufoo_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  // Wufoo uses HTTP Basic: the API key is the username and the password is ignored (any value works).
  if (token) headers.Authorization = `Basic ${Buffer.from(`${token}:footastic`).toString('base64')}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function wufoo_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Wufoo API error ${status}`
}

const wufooConnector: ConnectorDefinition = {
  key: 'wufoo',
  name: 'Wufoo',
  operations: {
    list_forms: {
      name: 'List Forms',
      description: 'List forms in Wufoo',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = wufoo_base(ctx)
        if (!base) return { data: null, error: NO_SUBDOMAIN }
        const url = `${base}/forms.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: wufoo_headers(wufoo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: wufoo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Wufoo request failed' }
        }
      },
    },
    get_form: {
      name: 'Get Form',
      description: 'Get a form by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = wufoo_base(ctx)
        if (!base) return { data: null, error: NO_SUBDOMAIN }
        const url = `${base}/forms/${encodeURIComponent(String(input.form_id))}.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: wufoo_headers(wufoo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: wufoo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Wufoo request failed' }
        }
      },
    },
    list_entries: {
      name: 'List Entries',
      description: 'List entries for a form',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const base = wufoo_base(ctx)
        if (!base) return { data: null, error: NO_SUBDOMAIN }
        const url = `${base}/forms/${encodeURIComponent(String(input.form_id))}/entries.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: wufoo_headers(wufoo_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: wufoo_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Wufoo request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_forms` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await wufooConnector.operations.list_forms.execute(ctx, {})
      if (result.error) { recordProbeFailure('wufoo', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('wufoo', probeError); return false }
  },
}

export default wufooConnector
