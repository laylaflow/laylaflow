import { fetchToPublicHost } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Mastodon federated social connector. Uses an OAuth access token. Base URL is the user Mastodon instance.
 */
const BASE = '' // User-provided base URL

function mastodon_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function mastodon_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function mastodon_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Mastodon API error ${status}`
}

const mastodonConnector: ConnectorDefinition = {
  key: 'mastodon',
  name: 'Mastodon',
  operations: {
    get_account: {
      name: 'Get Account',
      description: 'Get the authenticated account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mastodon_token(ctx)
        if (!token) return { data: null, error: 'Mastodon API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Mastodon base URL is required' }
        const url = `${baseUrl}/api/v1/accounts/verify_credentials`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: mastodon_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mastodon_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mastodon request failed' }
        }
      },
    },
    list_statuses: {
      name: 'List Statuses',
      description: 'List statuses by an account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mastodon_token(ctx)
        if (!token) return { data: null, error: 'Mastodon API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Mastodon base URL is required' }
        const url = `${baseUrl}/api/v1/accounts/${String(input.account_id)}/statuses`
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: mastodon_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mastodon_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mastodon request failed' }
        }
      },
    },
    create_status: {
      name: 'Create Status',
      description: 'Post a new status. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mastodon_token(ctx)
        if (!token) return { data: null, error: 'Mastodon API key is required' }
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Mastodon base URL is required' }
        const url = `${baseUrl}/api/v1/statuses`
        try {
          const body = JSON.stringify(input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: mastodon_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mastodon_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mastodon request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `get_account` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await mastodonConnector.operations.get_account.execute(ctx, {})
      if (result.error) { recordProbeFailure('mastodon', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('mastodon', probeError); return false }
  },
}

export default mastodonConnector
