import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Reddit workflow connector — lets a LaylaFlow workflow monitor brand
 * mentions on Reddit (used in #21 — brand mention alert across Reddit, X,
 * and News).
 *
 * Auth: a Reddit personal-use script token (clientId + clientSecret +
 * username + password). The connector exchanges them for an OAuth2 access
 * token. API: https://www.reddit.com/dev/api/oauth/
 *
 * Operations: search_reddit, get_subreddit_posts, get_user, get_post.
 */
const redditConnector: ConnectorDefinition = {
  key: 'reddit',
  name: 'Reddit',
  operations: {
    search_reddit: {
      name: 'Search Reddit',
      description: 'Search Reddit for posts matching a query (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshRedditToken(ctx)
        if (typeof token !== 'string') return token
        const q = String(input.query || input.q || '')
        if (!q) return { data: null, error: 'query is required' }
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        const params = new URLSearchParams({ q: String(q), limit: String(limit), sort: String(input.sort || 'relevance'), t: String(input.time || 'all'), type: 'link' })

        try {
          const response = await fetchWithoutRedirects(`https://oauth.reddit.com/search?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'LaylaFlow/1.0', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Reddit API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { posts: ((data as Record<string, unknown>).data as Record<string, unknown>).children || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Reddit request failed' }
        }
      },
    },
    get_subreddit_posts: {
      name: 'Get Subreddit Posts',
      description: 'List posts from a specific subreddit (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshRedditToken(ctx)
        if (typeof token !== 'string') return token
        const subreddit = String(input.subreddit || '')
        if (!subreddit) return { data: null, error: 'subreddit is required' }
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit), sort: String(input.sort || 'hot') })

        try {
          const response = await fetchWithoutRedirects(`https://oauth.reddit.com/r/${encodeURIComponent(subreddit)}/${String(input.sort || 'hot')}?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'LaylaFlow/1.0', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Reddit API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { posts: ((data as Record<string, unknown>).data as Record<string, unknown>).children || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Reddit request failed' }
        }
      },
    },
    get_post: {
      name: 'Get Post',
      description: 'Get a single Reddit post by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await refreshRedditToken(ctx)
        if (typeof token !== 'string') return token
        const postId = String(input.post_id || '')
        if (!postId) return { data: null, error: 'post_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://oauth.reddit.com/comments/${encodeURIComponent(postId)}?limit=1`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'LaylaFlow/1.0', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Reddit API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const postListing = Array.isArray(data) && data.length > 0 ? (data[0] as Record<string, unknown>) : null
          const children = ((postListing?.data as Record<string, unknown>)?.children as unknown[]) || []
          return { data: children.length > 0 ? children[0] : null }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Reddit request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await refreshRedditToken(ctx)
    if (typeof token !== 'string') {
      recordProbeFailure('reddit', new Error(token.error || 'Reddit token request failed'))
      return false
    }
    return Boolean(token)
  },
}

async function refreshRedditToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || '')
  const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || '')
  const username = String((ctx.auth as Record<string, unknown>).username || '')
  const password = String((ctx.auth as Record<string, unknown>).password || '')
  if (!clientId || !clientSecret || !username || !password) {
    return { data: null, error: 'Reddit credentials are required (clientId, clientSecret, username, password — store them on the credential)' }
  }
  try {
    const response = await fetchWithoutRedirects('https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'LaylaFlow/1.0',
      },
      body: new URLSearchParams({ grant_type: 'password', username, password }).toString(),
      signal: ctx.signal ?? AbortSignal.timeout(15000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Reddit OAuth error ${response.status}` }
    const token = (data as Record<string, unknown>).access_token
    return typeof token === 'string' ? token : { data: null, error: 'Reddit OAuth did not return an access token' }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Reddit OAuth request failed' }
  }
}

export default redditConnector
