import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * YouTube workflow connector (via Google/YouTube Data API v3) — lets a
 * LaylaFlow workflow search YouTube and read video details (used in #16 —
 * YouTube video to LinkedIn, X, and blog post repurposer).
 *
 * Auth: reuses the existing Google OAuth2 access token (the same one Gmail
 * and Google Sheets use). The customer stores the access token (or full
 * OAuth2 credential with refresh_token) on the connector credential. API:
 * https://developers.google.com/youtube/v3/docs
 *
 * Operations: search_videos, get_video, get_channel, list_my_videos.
 */
const youtubeConnector: ConnectorDefinition = {
  key: 'youtube',
  name: 'YouTube',
  operations: {
    search_videos: {
      name: 'Search Videos',
      description: 'Search YouTube for videos matching a query (max 50 per page; YouTube caps at 50)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token
        const q = String(input.query || input.q || '')
        if (!q) return { data: null, error: 'query is required' }
        const maxResults = clampPageSize(Number(input.max_results || 25), { fallback: 25, max: 50 })
        const params = new URLSearchParams({ part: 'snippet', q: String(q), maxResults: String(maxResults), type: 'video', access_token: token })

        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `YouTube API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { videos: (data as Record<string, unknown>).items || [], page_info: (data as Record<string, unknown>).pageInfo } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'YouTube request failed' }
        }
      },
    },
    get_video: {
      name: 'Get Video',
      description: 'Get a single YouTube video by id (snippet, statistics, content details)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token
        const videoId = String(input.video_id || input.id || '')
        if (!videoId) return { data: null, error: 'video_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${encodeURIComponent(videoId)}&access_token=${encodeURIComponent(token)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `YouTube API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const items = (data as Record<string, unknown>).items as unknown[]
          return { data: items && items.length > 0 ? items[0] : null }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'YouTube request failed' }
        }
      },
    },
    get_channel: {
      name: 'Get Channel',
      description: 'Get a YouTube channel by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token
        const channelId = String(input.channel_id || input.id || '')
        if (!channelId) return { data: null, error: 'channel_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(channelId)}&access_token=${encodeURIComponent(token)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `YouTube API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const items = (data as Record<string, unknown>).items as unknown[]
          return { data: items && items.length > 0 ? items[0] : null }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'YouTube request failed' }
        }
      },
    },
    list_my_videos: {
      name: 'List My Videos',
      description: 'List videos owned by the authenticated user (max 50 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = await resolveGoogleAccessToken(ctx)
        if (typeof token !== 'string') return token
        const maxResults = clampPageSize(Number(input.max_results || 25), { fallback: 25, max: 50 })
        const params = new URLSearchParams({ part: 'snippet', mine: 'true', maxResults: String(maxResults), access_token: token })

        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `YouTube API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { videos: (data as Record<string, unknown>).items || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'YouTube request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = await resolveGoogleAccessToken(ctx)
    if (typeof token !== 'string') return false
    try {
      const response = await fetchWithoutRedirects(`https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=1&access_token=${encodeURIComponent(token)}`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('youtube', probeError)
      return false
    }
  },
}

/** Resolve a Google access token — reuses the same refresh-token helper as Google Forms. */
async function resolveGoogleAccessToken(ctx: ConnectorContext): Promise<string | ConnectorResponse> {
  const accessToken = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || (ctx.auth as Record<string, unknown>).apiKey || '')
  const refreshToken = String((ctx.auth as Record<string, unknown>).refreshToken || (ctx.auth as Record<string, unknown>).refresh_token || '')
  if (refreshToken) {
    const clientId = String((ctx.auth as Record<string, unknown>).clientId || (ctx.auth as Record<string, unknown>).client_id || process.env.GOOGLE_CLIENT_ID || '')
    const clientSecret = String((ctx.auth as Record<string, unknown>).clientSecret || (ctx.auth as Record<string, unknown>).client_secret || process.env.GOOGLE_CLIENT_SECRET || '')
    if (!clientId || !clientSecret) return { data: null, error: 'YouTube needs clientId and clientSecret alongside refreshToken (or set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET on the server)' }
    try {
      const response = await fetchWithoutRedirects('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }).toString(),
        signal: ctx.signal ?? AbortSignal.timeout(15000),
      })
      const data = await readBoundedJson(response)
      if (!response.ok) {
        const msg = (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string
        return { data: null, error: msg || `Google OAuth error ${response.status}` }
      }
      const newToken = (data as Record<string, unknown>).access_token
      return typeof newToken === 'string' ? newToken : { data: null, error: 'Google OAuth did not return an access token' }
    } catch (err) {
      return { data: null, error: err instanceof Error ? err.message : 'Google OAuth request failed' }
    }
  }
  if (!accessToken) return { data: null, error: 'YouTube access token is required (store accessToken or refreshToken on the credential)' }
  return accessToken
}

export default youtubeConnector
