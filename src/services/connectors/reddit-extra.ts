import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Reddit extra operations. Uses an OAuth access token. API: https://www.reddit.com/dev/api/
 */
const BASE = 'https://oauth.reddit.com'

function reddit_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function reddit_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function reddit_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Reddit Extra API error ${status}`
}

const reddit_extraConnector: ConnectorDefinition = {
  key: 'reddit_extra',
  name: 'Reddit Extra',
  operations: {
    get_subreddit: {
      name: 'Get Subreddit',
      description: 'Get a subreddit by name',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/r/${String(input.subreddit)}/about`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: reddit_extra_headers(reddit_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: reddit_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Reddit Extra request failed' }
        }
      },
    },
    list_posts: {
      name: 'List Posts',
      description: 'List hot posts in a subreddit',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/r/${String(input.subreddit)}/hot`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: reddit_extra_headers(reddit_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: reddit_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Reddit Extra request failed' }
        }
      },
    },
    submit_post: {
      name: 'Submit Post',
      description: 'Submit a new post. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/api/submit`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: reddit_extra_headers(reddit_extra_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: reddit_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Reddit Extra request failed' }
        }
      },
    },
  },
}

export default reddit_extraConnector
