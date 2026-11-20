import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * LinkedIn workflow connector — lets a FlowPilot workflow post to a user's
 * LinkedIn feed and read profile data (used in #7 — LinkedIn connection
 * request to personalized icebreaker draft, and #16 — content repurposer
 * to LinkedIn).
 *
 * Auth: a LinkedIn OAuth2 access token (Bearer). The customer stores it as
 * the connector credential (bearer_token auth type, or api_key with the
 * token as the apiKey). API:
 * https://learn.microsoft.com/en-us/linkedin/
 *
 * Operations: post_share, get_user, get_user_posts.
 */
const linkedinConnector: ConnectorDefinition = {
  key: 'linkedin',
  name: 'LinkedIn',
  operations: {
    post_share: {
      name: 'Post Share',
      description: 'Post a text or article share to the user\'s LinkedIn feed. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'LinkedIn access token is required' }
        const author = String(input.author_urn || (ctx.auth as Record<string, unknown>).author_urn || '')
        if (!author) return { data: null, error: 'author_urn is required (the LinkedIn person URN, e.g. urn:li:person:XXXX)' }
        const text = String(input.text || '')
        if (!text) return { data: null, error: 'text (the share text) is required' }

        const body: Record<string, unknown> = {
          author: String(author),
          lifecycleState: 'PUBLISHED',
          specificContent: {
            'com.linkedin.ugcPost': {
              shareContent: {
                shareCommentary: { text: String(text) },
                shareMediaCategory: String(input.media_category || 'NONE'),
              },
            },
          },
          visibility: { 'com.linkedin.ugcPost': { sharing: 'PUBLIC' } },
        }

        try {
          const response = await fetchWithoutRedirects('https://api.linkedin.com/v2/ugcPosts', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'X-Restli-Protocol-Version': '2.0.0' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `LinkedIn API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'LinkedIn request failed' }
        }
      },
    },
    get_user: {
      name: 'Get User Profile',
      description: 'Get the LinkedIn profile for the access token holder',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'LinkedIn access token is required' }

        try {
          const response = await fetchWithoutRedirects('https://api.linkedin.com/v2/me?projection=(id,firstName,lastName,localizedHeadline,profilePicture)', {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-Restli-Protocol-Version': '2.0.0' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `LinkedIn API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'LinkedIn request failed' }
        }
      },
    },
    get_user_posts: {
      name: 'Get User Posts',
      description: 'List recent posts by the user (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'LinkedIn access token is required' }
        const authorUrn = String(input.author_urn || (ctx.auth as Record<string, unknown>).author_urn || '')
        if (!authorUrn) return { data: null, error: 'author_urn is required' }
        const count = clampPageSize(input.count, { fallback: 10, max: 100 })
        const params = new URLSearchParams({ q: 'author', author: String(authorUrn), count: String(count) })

        try {
          const response = await fetchWithoutRedirects(`https://api.linkedin.com/v2/posts?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-Restli-Protocol-Version': '2.0.0' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `LinkedIn API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { posts: (data as Record<string, unknown>).elements || [], paging: (data as Record<string, unknown>).paging } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'LinkedIn request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.linkedin.com/v2/me', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-Restli-Protocol-Version': '2.0.0' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('linkedin', probeError)
      return false
    }
  },
}

export default linkedinConnector
