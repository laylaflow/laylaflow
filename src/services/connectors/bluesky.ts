import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Bluesky connector — uses a session access token. API: https://atproto.com/
 */
const BASE = 'https://bsky.social/xrpc'

function bluesky_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function bluesky_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function bluesky_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Bluesky API error ${status}`
}

const blueskyConnector: ConnectorDefinition = {
  key: 'bluesky',
  name: 'Bluesky',
  operations: {
    get_profile: {
      name: 'Get Profile',
      description: 'Get the user profile',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bluesky_token(ctx)
        if (!token) return { data: null, error: 'Bluesky API key is required' }
        const actor = String(input.actor || input.handle || ctx.auth.username || '')
        if (!actor) return { data: null, error: 'Bluesky actor (handle or DID) is required' }
        const url = `${BASE}/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: bluesky_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bluesky_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bluesky request failed' }
        }
      },
    },
    list_posts: {
      name: 'List Posts',
      description: 'List posts by the user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bluesky_token(ctx)
        if (!token) return { data: null, error: 'Bluesky API key is required' }
        const actor = String(input.actor || input.handle || ctx.auth.username || '')
        if (!actor) return { data: null, error: 'Bluesky actor (handle or DID) is required' }
        const limit = Math.min(Math.max(Math.trunc(Number(input.limit)) || 50, 1), 100)
        const url = `${BASE}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=${limit}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: bluesky_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bluesky_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bluesky request failed' }
        }
      },
    },
    create_post: {
      name: 'Create Post',
      description: 'Create a new post. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = bluesky_token(ctx)
        if (!token) return { data: null, error: 'Bluesky API key is required' }
        const url = `${BASE}/com.atproto.repo.createRecord`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: bluesky_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bluesky_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bluesky request failed' }
        }
      },
    },
  },
}

export default blueskyConnector
