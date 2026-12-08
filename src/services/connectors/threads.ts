import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Threads (Meta) connector — uses an access token. API: https://developers.facebook.com/docs/threads
 */
const BASE = 'https://graph.threads.net/v1.0'

function threads_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function threads_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function threads_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Threads API error ${status}`
}

const threadsConnector: ConnectorDefinition = {
  key: 'threads',
  name: 'Threads',
  operations: {
    get_user: {
      name: 'Get User',
      description: 'Get the authenticated user profile',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = threads_token(ctx)
        if (!token) return { data: null, error: 'Threads API key is required' }
        const url = `${BASE}/me`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: threads_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: threads_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Threads request failed' }
        }
      },
    },
    list_posts: {
      name: 'List Posts',
      description: 'List posts by the user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = threads_token(ctx)
        if (!token) return { data: null, error: 'Threads API key is required' }
        const url = `${BASE}/me/posts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: threads_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: threads_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Threads request failed' }
        }
      },
    },
    create_post: {
      name: 'Create Post',
      description: 'Create a new post. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = threads_token(ctx)
        if (!token) return { data: null, error: 'Threads API key is required' }
        const url = `${BASE}/${String(input.user_id)}/threads`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: threads_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: threads_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Threads request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `get_user` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await threadsConnector.operations.get_user.execute(ctx, {})
      if (result.error) { recordProbeFailure('threads', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('threads', probeError); return false }
  },
}

export default threadsConnector
