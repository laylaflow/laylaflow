import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * X (Twitter) workflow connector — lets a LaylaFlow workflow post tweets,
 * search for mentions, and read tweets (used in #16 — content repurposer
 * to X, and #21 — brand mention alert).
 *
 * Auth: a Bearer token (the user's X API access token). The customer stores
 * it as the connector credential (bearer_token auth type). API:
 * https://docs.x.com/docs/api-reference
 *
 * Operations: post_tweet, search_recent, get_tweet, get_user.
 */
const xConnector: ConnectorDefinition = {
  key: 'x',
  name: 'X (Twitter)',
  operations: {
    post_tweet: {
      name: 'Post Tweet',
      description: 'Post a tweet. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'X (Twitter) access token is required' }
        const text = String(input.text || '')
        if (!text) return { data: null, error: 'text (the tweet content) is required' }

        const body: Record<string, unknown> = { text: String(text) }

        try {
          const response = await fetchWithoutRedirects('https://api.x.com/2/tweets', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.detail as string || (data as Record<string, unknown>)?.title as string || (data as Record<string, unknown>)?.message as string || `X API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'X request failed' }
        }
      },
    },
    reply_to_tweet: {
      name: 'Reply to Tweet',
      description: 'Reply to a Tweet by ID. X may restrict replies unless the original author mentioned your account or quoted one of your posts.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = ctx.auth as Record<string, unknown>
        const token = String(auth.accessToken || auth.access_token || ctx.auth.apiKey || auth.token || '')
        if (!token) return { data: null, error: 'X (Twitter) access token is required' }
        const tweetId = String(input.tweet_id || input.in_reply_to_tweet_id || '').trim()
        if (!/^\\d{1,19}$/.test(tweetId)) return { data: null, error: 'tweet_id must be a numeric X post ID' }
        const text = String(input.text || '').trim()
        if (!text) return { data: null, error: 'text (the reply content) is required' }

        try {
          const response = await fetchWithoutRedirects('https://api.x.com/2/tweets', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ text, reply: { in_reply_to_tweet_id: tweetId } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.detail as string || (data as Record<string, unknown>)?.title as string || (data as Record<string, unknown>)?.message as string || `X API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'X reply request failed' }
        }
      },
    },
    search_recent: {
      name: 'Search Recent Tweets',
      description: 'Search recent tweets (last 7 days) for a query (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'X (Twitter) access token is required' }
        const query = String(input.query || '')
        if (!query) return { data: null, error: 'query is required' }
        const max_results = Math.min(Math.max(Math.trunc(Number(input.max_results || 50)), 10), 100)
        const params = new URLSearchParams({ query: String(query), max_results: String(max_results), 'tweet.fields': 'author_id,created_at,public_metrics' })

        try {
          const response = await fetchWithoutRedirects(`https://api.x.com/2/tweets/search/recent?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.detail as string || (data as Record<string, unknown>)?.title as string || (data as Record<string, unknown>)?.message as string || `X API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { tweets: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'X request failed' }
        }
      },
    },
    get_tweet: {
      name: 'Get Tweet',
      description: 'Get a single tweet by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'X (Twitter) access token is required' }
        const tweetId = String(input.tweet_id || input.id || '')
        if (!tweetId) return { data: null, error: 'tweet_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.x.com/2/tweets/${encodeURIComponent(tweetId)}?tweet.fields=author_id,created_at,public_metrics`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.detail as string || (data as Record<string, unknown>)?.title as string || `X API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'X request failed' }
        }
      },
    },
    get_user: {
      name: 'Get User',
      description: 'Get a single X user by username',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'X (Twitter) access token is required' }
        const username = String(input.username || '')
        if (!username) return { data: null, error: 'username is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.x.com/2/users/by/username/${encodeURIComponent(username)}?user.fields=public_metrics,created_at,description`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.detail as string || (data as Record<string, unknown>)?.title as string || `X API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'X request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.x.com/2/users/me', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('x', probeError)
      return false
    }
  },
}

export default xConnector
