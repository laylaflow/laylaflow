import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
import { instagramExtendedOperations } from './instagram-extended'

/**
 * Instagram workflow connector (via Meta Graph API) — lets a LaylaFlow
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
    ...instagramExtendedOperations,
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
    create_media_container: {
      name: 'Create Image Container',
      description: 'Create an unpublished Instagram image container from a public HTTPS image URL',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, accountId } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required', code: 'AUTH_MISSING', retryable: false }
        if (!accountId) return { data: null, error: 'instagram_account_id is required', code: 'INVALID_INPUT', retryable: false }
        const imageUrl = typeof input.image_url === 'string' ? input.image_url.trim() : ''
        const caption = typeof input.caption === 'string' ? input.caption : ''
        if (!/^https:\/\//i.test(imageUrl) || imageUrl.length > 2048) return { data: null, error: 'image_url must be a public HTTPS URL no longer than 2048 characters', code: 'INVALID_INPUT', retryable: false }
        if (caption.length > 2200) return { data: null, error: 'Instagram caption exceeds 2200 characters', code: 'INVALID_INPUT', retryable: false }
        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(accountId)}/media`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ image_url: imageUrl, ...(caption ? { caption } : {}), access_token: token }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const creationId = (data as Record<string, unknown>).id
          if (typeof creationId !== 'string' || !creationId) return { data: null, error: 'Instagram did not return a media container ID', code: 'PROVIDER_INVALID_RESPONSE', retryable: false }
          return { data: { creation_id: creationId, status: 'created' } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Instagram media container request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
        }
      },
    },
    publish_media_container: {
      name: 'Publish Image Container',
      description: 'Publish a previously created Instagram media container',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, accountId } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required', code: 'AUTH_MISSING', retryable: false }
        if (!accountId) return { data: null, error: 'instagram_account_id is required', code: 'INVALID_INPUT', retryable: false }
        const creationId = typeof input.creation_id === 'string' ? input.creation_id.trim() : ''
        if (!/^\d{5,40}$/.test(creationId)) return { data: null, error: 'creation_id must be a valid Instagram media container ID', code: 'INVALID_INPUT', retryable: false }
        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(accountId)}/media_publish`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ creation_id: creationId, access_token: token }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const mediaId = (data as Record<string, unknown>).id
          if (typeof mediaId !== 'string' || !mediaId) return { data: null, error: 'Instagram did not return the published media ID', code: 'PROVIDER_INVALID_RESPONSE', retryable: false }
          return { data: { id: mediaId, published: true } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Instagram publish request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
        }
      },
    },
    reply_to_comment: {
      name: 'Reply to Comment',
      description: 'Reply to a comment on an Instagram Business post',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token } = instagramAuth(ctx)
        if (!token) return { data: null, error: 'Instagram (Meta Graph API) access token is required', code: 'AUTH_MISSING', retryable: false }
        const commentId = typeof input.comment_id === 'string' ? input.comment_id.trim() : ''
        const message = typeof input.message === 'string' ? input.message.trim() : ''
        if (!/^\d{5,40}$/.test(commentId)) return { data: null, error: 'comment_id must be a valid Instagram comment ID', code: 'INVALID_INPUT', retryable: false }
        if (!message || message.length > 1000) return { data: null, error: 'message is required and must be no longer than 1000 characters', code: 'INVALID_INPUT', retryable: false }
        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(commentId)}/replies`, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ message, access_token: token }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Instagram API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Instagram comment reply failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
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
