import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Instagram workflow connector (via Meta Graph API) — lets a FlowPilot
 * workflow read Instagram media and post comments (used in #17 — Instagram
 * comment keyword to automated DM funnel, and #28 — UGC hashtag collector).
 *
 * Auth: a Meta Graph API access token (Bearer). The customer stores it as
 * the connector credential (bearer_token auth type, or api_key). The
 * Instagram Business Account id is stored on the credential as
 * `instagram_account_id`. API:
 * https://developers.facebook.com/docs/instagram-api/
 *
 * Operations: get_user, list_media, get_media, get_comments.
 */
const instagramConnector: ConnectorDefinition = {
  key: 'instagram',
  name: 'Instagram',
  operations: {
    get_user: {
      name: 'Get User',
      description: 'Get the Instagram Business Account profile',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, accountId } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required' }
        if (!accountId) return { data: null, error: 'instagram_account_id is required (the Meta Graph API Instagram Business Account id)' }

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(accountId)}?fields=username,followers_count,media_count,biography&access_token=${encodeURIComponent(token)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Instagram request failed' }
        }
      },
    },
    list_media: {
      name: 'List Media',
      description: 'List recent media for the Instagram Business Account (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, accountId } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required' }
        if (!accountId) return { data: null, error: 'instagram_account_id is required' }
        const limit = clampPageSize(input.limit, { fallback: 25, max: 100 })
        const params = new URLSearchParams({ fields: 'id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count', limit: String(limit), access_token: token })

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(accountId)}/media?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { media: (data as Record<string, unknown>).data || [], paging: (data as Record<string, unknown>).paging } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Instagram request failed' }
        }
      },
    },
    get_media: {
      name: 'Get Media',
      description: 'Get a single Instagram media item by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required' }
        const mediaId = String(input.media_id || '')
        if (!mediaId) return { data: null, error: 'media_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}?fields=id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count&access_token=${encodeURIComponent(token)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Instagram request failed' }
        }
      },
    },
    get_comments: {
      name: 'Get Comments',
      description: 'List comments on an Instagram media item (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required' }
        const mediaId = String(input.media_id || '')
        if (!mediaId) return { data: null, error: 'media_id is required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
        const params = new URLSearchParams({ fields: 'id,text,timestamp,from,like_count', limit: String(limit), access_token: token })

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}/comments?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { comments: (data as Record<string, unknown>).data || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Instagram request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { token, accountId } = instagramAuth(ctx)
    if (!token || !accountId) return false
    try {
      const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(accountId)}?fields=username&access_token=${encodeURIComponent(token)}`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('instagram', probeError)
      return false
    }
  },
}

function instagramAuth(ctx: ConnectorContext): { token: string; accountId: string } {
  const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
  const accountId = String((ctx.auth as Record<string, unknown>).instagramAccountId || (ctx.auth as Record<string, unknown>).instagram_account_id || '')
  return { token, accountId }
}

export default instagramConnector
