import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/** Pull the first TikTok error message from the {error:{message}} shape. */
function tiktokErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const error = root.error
  if (error && typeof error === 'object') {
    const msg = (error as Record<string, unknown>).message as string
    if (typeof msg === 'string' && msg) return msg
    const code = (error as Record<string, unknown>).code as string
    if (typeof code === 'string' && code) return code
  }
  const msg = root.message as string
  return typeof msg === 'string' ? msg : ''
}

/** Safe accessor for a nested property chain. */
function getPath(obj: unknown, ...keys: string[]): unknown {
  let current: unknown = obj
  for (const key of keys) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

/**
 * TikTok workflow connector (via TikTok Business API / Display API) — lets
 * a LaylaFlow workflow list a user's TikTok videos and get video info (used
 * in #18 — TikTok/Reels trend & hashtag daily digest).
 *
 * Auth: an OAuth2 access token (Bearer) plus the user's open_id. The
 * customer stores them on the connector credential (accessToken, open_id).
 * API: https://developers.tiktok.com/doc/
 *
 * Operations: list_videos, get_video, get_user_info.
 */
const tiktokConnector: ConnectorDefinition = {
  key: 'tiktok',
  name: 'TikTok',
  operations: {
    list_videos: {
      name: 'List Videos',
      description: 'List the user\'s TikTok videos (max 50 per page; TikTok caps at 50)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'TikTok access token is required' }
        const openId = String((ctx.auth as Record<string, unknown>).openId || (ctx.auth as Record<string, unknown>).open_id || '')
        if (!openId) return { data: null, error: 'open_id is required (the TikTok user open_id)' }
        const max_count = clampPageSize(input.max_count, { fallback: 20, max: 50 })
        const fields = 'id,title,video_description,create_time,share_count,view_count,like_count,comment_count'

        try {
          const response = await fetchWithoutRedirects(`https://open.tiktokapis.com/v2/video/list/?fields=${encodeURIComponent(fields)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ max_count }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: tiktokErrorMessage(data) || `TikTok API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { videos: getPath(data, "data", "videos") || [], has_more: getPath(data, "data", "has_more"), cursor: getPath(data, "data", "cursor") } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'TikTok request failed' }
        }
      },
    },
    get_video: {
      name: 'Get Video',
      description: 'Get a single TikTok video by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'TikTok access token is required' }
        const videoId = String(input.video_id || '')
        if (!videoId) return { data: null, error: 'video_id is required' }
        const fields = 'id,title,video_description,create_time,share_count,view_count,like_count,comment_count'

        try {
          const response = await fetchWithoutRedirects(`https://open.tiktokapis.com/v2/video/query/?fields=${encodeURIComponent(fields)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ queries: { video_ids: [String(videoId)] } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: tiktokErrorMessage(data) || `TikTok API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const videos = getPath(data, "data", "videos") as unknown[]
          return { data: videos && videos.length > 0 ? videos[0] : null }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'TikTok request failed' }
        }
      },
    },
    publish_video: {
      name: 'Publish Video',
      description: 'Publish a video to TikTok by URL pull. The source domain must be verified with TikTok and the token needs video.publish permission.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'TikTok access token is required', code: 'AUTH_MISSING', retryable: false }
        const videoUrl = typeof input.video_url === 'string' ? input.video_url.trim() : ''
        const title = typeof input.title === 'string' ? input.title : ''
        const privacy = String(input.privacy_level || 'SELF_ONLY')
        const privacyLevels = new Set(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'])
        if (!/^https:\/\//i.test(videoUrl) || videoUrl.length > 2048) return { data: null, error: 'video_url must be a public HTTPS URL no longer than 2048 characters', code: 'INVALID_INPUT', retryable: false }
        if (title.length > 2200) return { data: null, error: 'TikTok title exceeds 2200 characters', code: 'INVALID_INPUT', retryable: false }
        if (!privacyLevels.has(privacy)) return { data: null, error: 'privacy_level is not supported', code: 'INVALID_INPUT', retryable: false }
        try {
          const response = await fetchWithoutRedirects('https://open.tiktokapis.com/v2/post/publish/video/init/?fields=publish_id,upload_url', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              post_info: {
                title,
                privacy_level: privacy,
                disable_duet: input.disable_duet === true,
                disable_comment: input.disable_comment === true,
                disable_stitch: input.disable_stitch === true,
              },
              source_info: { source: 'PULL_FROM_URL', video_url: videoUrl },
            }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: tiktokErrorMessage(data) || `TikTok API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const payload = getPath(data, 'data')
          const publishId = getPath(payload, 'publish_id')
          if (typeof publishId !== 'string' || !publishId) return { data: null, error: 'TikTok did not return a publish_id', code: 'PROVIDER_INVALID_RESPONSE', retryable: false }
          return { data: { publish_id: publishId, upload_url: getPath(payload, 'upload_url') || null, status: 'processing' } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'TikTok publish request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
        }
      },
    },
    get_publish_status: {
      name: 'Get Publish Status',
      description: 'Check the processing and publication status of a TikTok video publish request',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'TikTok access token is required', code: 'AUTH_MISSING', retryable: false }
        const publishId = typeof input.publish_id === 'string' ? input.publish_id.trim() : ''
        if (!publishId || publishId.length > 256) return { data: null, error: 'publish_id is required', code: 'INVALID_INPUT', retryable: false }
        try {
          const response = await fetchWithoutRedirects('https://open.tiktokapis.com/v2/post/publish/status/fetch/?fields=publish_id,status,fail_reason,publicaly_available_post_id', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ publish_id: publishId }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: tiktokErrorMessage(data) || `TikTok API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: getPath(data, 'data') || {} }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'TikTok publish status request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
        }
      },
    },
    get_user_info: {
      name: 'Get User Info',
      description: 'Get the TikTok user info for the access token holder',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'TikTok access token is required' }
        const openId = String((ctx.auth as Record<string, unknown>).openId || (ctx.auth as Record<string, unknown>).open_id || '')
        if (!openId) return { data: null, error: 'open_id is required' }
        const fields = 'open_id,union_id,avatar_url,display_name,username,follower_count,following_count,likes_count'

        try {
          const response = await fetchWithoutRedirects(`https://open.tiktokapis.com/v2/user/info/?fields=${encodeURIComponent(fields)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: tiktokErrorMessage(data) || `TikTok API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: getPath(data, "data") }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'TikTok request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://open.tiktokapis.com/v2/user/info/?fields=open_id', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('tiktok', probeError)
      return false
    }
  },
}

export default tiktokConnector
