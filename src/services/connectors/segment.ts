import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Segment CDP connector — uses a Public API write key (Bearer).
 * Tracking API: identify, track, page, alias, group.
 * API: https://segment.com/docs/api/public-api/
 *
 * Segment's Tracking API accepts the workspace's "write key" (a public,
 * rate-limited per-source token) as the bearer credential. Write keys are
 * not secret — they are designed to ship in client SDKs — but every call is
 * still a write that pushes an event into the customer's CDP, so every
 * operation here is marked as a write requiring Human Approval.
 */
const SEGMENT_BASE = 'https://api.segment.io/v1'

function segmentAuth(ctx: ConnectorContext): string {
  const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
  return token ? `Bearer ${token}` : ''
}

function writeKeyMissing(): ConnectorResponse {
  return { data: null, error: 'Segment write key is required (set as apiKey)' }
}

const segmentConnector: ConnectorDefinition = {
  key: 'segment',
  name: 'Segment',
  operations: {
    identify_user: {
      name: 'Identify User',
      description: 'Send an identify call to Segment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = segmentAuth(ctx)
        if (!auth) return writeKeyMissing()
        const userId = String(input.user_id || input.userId || '')
        if (!userId) return { data: null, error: 'user_id is required' }
        const body: Record<string, unknown> = { userId }
        if (input.traits && typeof input.traits === 'object') body.traits = input.traits
        if (input.anonymous_id) body.anonymousId = String(input.anonymous_id)
        if (input.context && typeof input.context === 'object') body.context = input.context
        if (input.timestamp) body.timestamp = String(input.timestamp)
        try {
          const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/identify`, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response).catch(() => ({}))
          if (!response.ok) return { data, error: `Segment API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { sent: true, status: response.status } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Segment request failed' } }
      },
    },
    track_event: {
      name: 'Track Event',
      description: 'Send a track call to Segment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = segmentAuth(ctx)
        if (!auth) return writeKeyMissing()
        const userId = String(input.user_id || input.userId || '')
        if (!userId) return { data: null, error: 'user_id is required' }
        const event = String(input.event || input.event_name || '')
        if (!event) return { data: null, error: 'event is required' }
        const body: Record<string, unknown> = { userId, event }
        if (input.properties && typeof input.properties === 'object') body.properties = input.properties
        if (input.anonymous_id) body.anonymousId = String(input.anonymous_id)
        if (input.context && typeof input.context === 'object') body.context = input.context
        if (input.timestamp) body.timestamp = String(input.timestamp)
        try {
          const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/track`, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response).catch(() => ({}))
          if (!response.ok) return { data, error: `Segment API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { sent: true, status: response.status } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Segment request failed' } }
      },
    },
    page_view: {
      name: 'Page View',
      description: 'Send a page call to Segment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = segmentAuth(ctx)
        if (!auth) return writeKeyMissing()
        const userId = String(input.user_id || input.userId || '')
        if (!userId) return { data: null, error: 'user_id is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name (page name) is required' }
        const body: Record<string, unknown> = { userId, name }
        if (input.properties && typeof input.properties === 'object') body.properties = input.properties
        if (input.category) body.category = String(input.category)
        if (input.anonymous_id) body.anonymousId = String(input.anonymous_id)
        if (input.context && typeof input.context === 'object') body.context = input.context
        if (input.timestamp) body.timestamp = String(input.timestamp)
        try {
          const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/page`, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response).catch(() => ({}))
          if (!response.ok) return { data, error: `Segment API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { sent: true, status: response.status } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Segment request failed' } }
      },
    },
    alias_user: {
      name: 'Alias User',
      description: 'Merge an anonymous user identity into a known one. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = segmentAuth(ctx)
        if (!auth) return writeKeyMissing()
        const userId = String(input.user_id || input.userId || '')
        if (!userId) return { data: null, error: 'user_id is required (the new known ID)' }
        const previousId = String(input.previous_id || input.previousId || '')
        if (!previousId) return { data: null, error: 'previous_id is required (the anonymous ID to alias from)' }
        const body: Record<string, unknown> = { userId, previousId }
        if (input.context && typeof input.context === 'object') body.context = input.context
        if (input.timestamp) body.timestamp = String(input.timestamp)
        try {
          const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/alias`, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response).catch(() => ({}))
          if (!response.ok) return { data, error: `Segment API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { sent: true, status: response.status } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Segment request failed' } }
      },
    },
    group_identify: {
      name: 'Group Identify',
      description: 'Associate a user with a group and add group traits. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = segmentAuth(ctx)
        if (!auth) return writeKeyMissing()
        const userId = String(input.user_id || input.userId || '')
        if (!userId) return { data: null, error: 'user_id is required' }
        const groupId = String(input.group_id || input.groupId || '')
        if (!groupId) return { data: null, error: 'group_id is required' }
        const body: Record<string, unknown> = { userId, groupId }
        if (input.traits && typeof input.traits === 'object') body.traits = input.traits
        if (input.anonymous_id) body.anonymousId = String(input.anonymous_id)
        if (input.context && typeof input.context === 'object') body.context = input.context
        if (input.timestamp) body.timestamp = String(input.timestamp)
        try {
          const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/group`, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response).catch(() => ({}))
          if (!response.ok) return { data, error: `Segment API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { sent: true, status: response.status } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Segment request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const auth = segmentAuth(ctx)
    if (!auth) return false
    try {
      // Segment's Tracking API accepts any well-formed JSON event and returns
      // 200 even when the event is dropped (e.g. invalid write key), so a 200
      // does not prove auth. We still issue a tiny identify call: a 401/403
      // proves the key is wrong, a 200 proves the request reached Segment.
      const response = await fetchWithoutRedirects(`${SEGMENT_BASE}/identify`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ userId: 'laylaflow_connection_test' }),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok || response.status === 202
    } catch (probeError) { recordProbeFailure('segment', probeError); return false }
  },
}

export default segmentConnector
