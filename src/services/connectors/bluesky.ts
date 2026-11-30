import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { clampPageSize } from './pagination'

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

type BlueskySession = { token: string; did?: string } | { error: string }

/**
 * A pasted access token is used as-is. Otherwise a handle (username) and app password
 * open a session first: access tokens expire after about two hours, so a stored
 * token alone stops working. Never use the account's main password here.
 */
async function bluesky_session(ctx: ConnectorContext): Promise<BlueskySession> {
  const token = bluesky_token(ctx)
  if (token) return { token }
  const identifier = String(ctx.auth.username || '')
  const password = String(ctx.auth.password || '')
  if (!identifier || !password) return { error: 'Bluesky access token, or a handle and app password, is required' }
  try {
    const response = await fetchWithoutRedirects(`${BASE}/com.atproto.server.createSession`, {
      method: 'POST',
      headers: bluesky_headers('', true),
      body: JSON.stringify({ identifier, password }),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response) as Record<string, unknown> | null
    if (!response.ok || typeof data?.accessJwt !== 'string') return { error: bluesky_error(data, response.status) }
    return { token: data.accessJwt, did: typeof data.did === 'string' ? data.did : undefined }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Bluesky login failed' }
  }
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
        const session = await bluesky_session(ctx)
        if ('error' in session) return { data: null, error: session.error }
        const token = session.token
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
        const session = await bluesky_session(ctx)
        if ('error' in session) return { data: null, error: session.error }
        const token = session.token
        const actor = String(input.actor || input.handle || ctx.auth.username || '')
        if (!actor) return { data: null, error: 'Bluesky actor (handle or DID) is required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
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
        const session = await bluesky_session(ctx)
        if ('error' in session) return { data: null, error: session.error }
        const token = session.token
        const url = `${BASE}/com.atproto.repo.createRecord`
        try {
          // `text` is the shortcut for a plain post; a full createRecord body is still accepted as-is.
          let payload: Record<string, unknown> = input
          if (typeof input.text === 'string' && input.text && input.record === undefined) {
            const repo = String(input.repo || session.did || ctx.auth.username || '')
            if (!repo) return { data: null, error: 'Bluesky repo (handle or DID) is required to create a post' }
            payload = {
              repo,
              collection: 'app.bsky.feed.post',
              record: { $type: 'app.bsky.feed.post', text: input.text, createdAt: new Date().toISOString() },
            }
          }
          const body = JSON.stringify(payload)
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
    reply_to_post: {
      name: 'Reply to Post',
      description: 'Reply to a Bluesky post using its AT Protocol URI and CID. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const session = await bluesky_session(ctx)
        if ('error' in session) return { data: null, error: session.error }
        const text = typeof input.text === 'string' ? input.text.trim() : ''
        const parentUri = String(input.parent_uri || input.parentUri || '')
        const parentCid = String(input.parent_cid || input.parentCid || '')
        const rootUri = String(input.root_uri || input.rootUri || parentUri)
        const rootCid = String(input.root_cid || input.rootCid || parentCid)
        const repo = String(input.repo || session.did || ctx.auth.username || '')
        if (!text) return { data: null, error: 'Reply text is required' }
        if (!repo) return { data: null, error: 'Bluesky repo (handle or DID) is required to reply' }
        if (!parentUri || !parentCid || !rootUri || !rootCid) {
          return { data: null, error: 'Reply requires parent_uri, parent_cid and (for threaded replies) root_uri and root_cid' }
        }
        const payload = {
          repo,
          collection: 'app.bsky.feed.post',
          record: {
            $type: 'app.bsky.feed.post',
            text,
            createdAt: new Date().toISOString(),
            reply: {
              root: { uri: rootUri, cid: rootCid },
              parent: { uri: parentUri, cid: parentCid },
            },
          },
        }
        try {
          const response = await fetchWithoutRedirects(`${BASE}/com.atproto.repo.createRecord`, {
            method: 'POST',
            headers: bluesky_headers(session.token, true),
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: bluesky_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Bluesky reply failed' }
        }
      },
    },
  },

  // Opening a session is the credential check: it validates a pasted token's presence or the handle + app password.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const session = await bluesky_session(ctx)
    if ('error' in session) { recordProbeFailure('bluesky', session.error); return false }
    return true
  },
}

export default blueskyConnector
