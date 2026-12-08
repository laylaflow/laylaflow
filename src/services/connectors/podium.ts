import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Podium v4 connector. Podium authenticates through OAuth 2 bearer access
 * tokens. Message reads/sends use the Messenger API; inboxes are not a v4
 * resource and are intentionally not exposed as an endpoint.
 */
const PODIUM_BASE = 'https://api.podium.com/v4'
const PODIUM_VERSION = '2021.4.1'

function podiumToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || '')
}

function podiumHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'podium-version': PODIUM_VERSION,
  }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function podiumEnvelope(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data
  const root = data as Record<string, unknown>
  return Object.prototype.hasOwnProperty.call(root, 'data') ? root.data : data
}

function podiumError(data: unknown, status: number): string {
  const envelope = podiumEnvelope(data)
  const root = envelope && typeof envelope === 'object' && !Array.isArray(envelope)
    ? envelope as Record<string, unknown>
    : data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {}
  for (const key of ['message', 'detail', 'moreInfo']) {
    if (typeof root[key] === 'string' && root[key]) return root[key] as string
  }
  return typeof root.code === 'string' ? `Podium ${root.code} (${status})` : `Podium API error ${status}`
}

function podiumPage(data: unknown, key: string): ConnectorResponse['data'] {
  const root = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
  const envelope = root.data
  const metadata = root.metadata && typeof root.metadata === 'object' && !Array.isArray(root.metadata)
    ? root.metadata as Record<string, unknown>
    : {}
  const items = Array.isArray(envelope)
    ? envelope
    : envelope && typeof envelope === 'object' && !Array.isArray(envelope) && Array.isArray((envelope as Record<string, unknown>)[key])
      ? (envelope as Record<string, unknown>)[key]
      : Array.isArray(root[key])
        ? root[key]
        : []
  const nextCursor = typeof metadata.nextCursor === 'string'
    ? metadata.nextCursor
    : typeof root.nextCursor === 'string'
      ? root.nextCursor
      : null
  return { [key]: items, nextCursor, meta: metadata }
}

function podiumResource(data: unknown, key: string): ConnectorResponse['data'] {
  return { [key]: podiumEnvelope(data) }
}

function podiumIdentifier(input: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

async function podiumRequest(
  ctx: ConnectorContext,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: unknown }> {
  const response = await fetchWithoutRedirects(`${PODIUM_BASE}${path}`, {
    ...init,
    headers: { ...podiumHeaders(token, Boolean(init.body)), ...(init.headers as Record<string, string> | undefined) },
    signal: init.signal || ctx.signal || AbortSignal.timeout(30_000),
  })
  return { response, data: await readBoundedJson(response) }
}

function podiumFailure(response: Response, data: unknown): ConnectorResponse {
  return {
    data,
    error: podiumError(data, response.status),
    ...providerStatusFields(response.status, response.headers.get('retry-after')),
  }
}

const podiumConnector: ConnectorDefinition = {
  key: 'podium',
  name: 'Podium',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List Podium contacts with cursor pagination',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const query = new URLSearchParams({ limit: String(clampPageSize(input.limit, { fallback: 10, max: 100 })) })
        if (input.cursor) query.set('cursor', String(input.cursor))
        if (!input.cursor && input.updated_at) query.set('updated_at', String(input.updated_at))
        try {
          const { response, data } = await podiumRequest(ctx, token, `/contacts?${query.toString()}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumPage(data, 'contacts') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Retrieve a contact by uid, email address, or phone number',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const identifier = podiumIdentifier(input, 'identifier', 'contact_id', 'id', 'email', 'phone_number')
        if (!identifier) return { data: null, error: 'identifier, contact_id, email, or phone_number is required' }
        try {
          const { response, data } = await podiumRequest(ctx, token, `/contacts/${encodeURIComponent(identifier)}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumResource(data, 'contact') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a Podium contact. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const name = String(input.name || '').trim()
        const locations = Array.isArray(input.locations) ? input.locations.filter((value): value is string => typeof value === 'string' && value.trim().length > 0) : []
        if (!name) return { data: null, error: 'name is required' }
        if (locations.length === 0) return { data: null, error: 'locations must contain at least one Podium location UID' }
        const body: Record<string, unknown> = { name, locations }
        if (input.phone_number) {
          const phoneNumber = String(input.phone_number).trim()
          if (!/^\+[1-9]\d{1,15}$/.test(phoneNumber)) return { data: null, error: 'phone_number must use E.164 format' }
          body.phoneNumber = phoneNumber
        }
        if (input.email) body.email = String(input.email)
        if (Array.isArray(input.attributes)) body.attributes = input.attributes
        if (Array.isArray(input.tags)) body.tags = input.tags
        if (input.contact_status && typeof input.contact_status === 'object' && !Array.isArray(input.contact_status)) body.contactStatus = input.contact_status
        try {
          const { response, data } = await podiumRequest(ctx, token, '/contacts', { method: 'POST', body: JSON.stringify(body) })
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumResource(data, 'contact') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    update_contact: {
      name: 'Update Contact',
      description: 'Update a Podium contact by uid, email address, or phone number. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const identifier = podiumIdentifier(input, 'identifier', 'contact_id', 'id', 'email', 'phone_number')
        if (!identifier) return { data: null, error: 'identifier, contact_id, email, or phone_number is required' }
        const body: Record<string, unknown> = {}
        if (input.name !== undefined) body.name = String(input.name)
        if (input.email !== undefined) body.email = String(input.email)
        if (input.phone_number !== undefined) {
          const phoneNumber = String(input.phone_number).trim()
          if (phoneNumber && !/^\+[1-9]\d{1,15}$/.test(phoneNumber)) return { data: null, error: 'phone_number must use E.164 format' }
          body.phoneNumber = phoneNumber || null
        }
        if (Array.isArray(input.locations)) body.locations = input.locations
        if (input.contact_status && typeof input.contact_status === 'object' && !Array.isArray(input.contact_status)) body.contactStatus = input.contact_status
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one of name, email, phone_number, locations, or contact_status is required' }
        try {
          const { response, data } = await podiumRequest(ctx, token, `/contacts/${encodeURIComponent(identifier)}`, { method: 'PATCH', body: JSON.stringify(body) })
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumResource(data, 'contact') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    list_locations: {
      name: 'List Locations',
      description: 'List Podium locations accessible to the connected account',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const query = new URLSearchParams({ limit: String(clampPageSize(input.limit, { fallback: 10, max: 100 })) })
        if (input.cursor) query.set('cursor', String(input.cursor))
        if (!input.cursor && input.search) query.set('search', String(input.search))
        if (!input.cursor && Array.isArray(input.search_fields)) for (const field of input.search_fields) query.append('searchFields[]', String(field))
        try {
          const { response, data } = await podiumRequest(ctx, token, `/locations?${query.toString()}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumPage(data, 'locations') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    list_conversations: {
      name: 'List Conversations',
      description: 'List Podium conversations with cursor pagination',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const query = new URLSearchParams({ limit: String(clampPageSize(input.limit, { fallback: 10, max: 100 })) })
        if (input.cursor) query.set('cursor', String(input.cursor))
        if (!input.cursor && input.location_uid) query.set('locationUid', String(input.location_uid))
        if (!input.cursor && input.since) query.set('since', String(input.since))
        if (!input.cursor && (input.order === 'asc' || input.order === 'desc')) query.set('order', String(input.order))
        else if (!input.cursor && input.since) query.set('order', 'asc')
        try {
          const { response, data } = await podiumRequest(ctx, token, `/conversations?${query.toString()}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumPage(data, 'conversations') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    get_conversation: {
      name: 'Get Conversation',
      description: 'Retrieve a Podium conversation by UID',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const uid = podiumIdentifier(input, 'conversation_uid', 'conversation_id', 'id')
        if (!uid) return { data: null, error: 'conversation_uid is required' }
        try {
          const { response, data } = await podiumRequest(ctx, token, `/conversations/${encodeURIComponent(uid)}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumResource(data, 'conversation') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    list_messages: {
      name: 'List Conversation Messages',
      description: 'List messages in a Podium conversation with cursor pagination',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const conversationUid = podiumIdentifier(input, 'conversation_uid', 'conversation_id')
        if (!conversationUid) return { data: null, error: 'conversation_uid is required' }
        const query = new URLSearchParams({ limit: String(clampPageSize(input.limit, { fallback: 10, max: 100 })) })
        if (input.cursor) query.set('cursor', String(input.cursor))
        if (!input.cursor && input.since) query.set('since', String(input.since))
        if (!input.cursor && (input.order === 'asc' || input.order === 'desc')) query.set('order', String(input.order))
        else if (!input.cursor && input.since) query.set('order', 'asc')
        try {
          const { response, data } = await podiumRequest(ctx, token, `/conversations/${encodeURIComponent(conversationUid)}/messages?${query.toString()}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumPage(data, 'messages') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Send a message through Podium to an email or phone channel. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const locationUid = String(input.location_uid || '').trim()
        const bodyText = String(input.body || '')
        const channelType = String(input.channel_type || 'email')
        const channelIdentifier = String(input.channel_identifier || '').trim()
        if (!locationUid || !bodyText || !channelIdentifier) return { data: null, error: 'location_uid, body, and channel_identifier are required' }
        if (channelType !== 'email' && channelType !== 'phone') return { data: null, error: 'channel_type must be email or phone' }
        if (channelType === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(channelIdentifier)) return { data: null, error: 'channel_identifier must be a valid email address for email channels' }
        if (channelType === 'phone' && !/^\+[1-9]\d{1,14}$/.test(channelIdentifier)) return { data: null, error: 'channel_identifier must use E.164 format for phone channels' }
        const payload: Record<string, unknown> = {
          body: bodyText,
          channel: { type: channelType, identifier: channelIdentifier },
          locationUid,
        }
        if (input.contact_name) payload.contactName = String(input.contact_name)
        if (input.sender_name) payload.senderName = String(input.sender_name)
        if (input.subject) payload.subject = String(input.subject)
        if (input.set_open_inbox !== undefined) payload.setOpenInbox = Boolean(input.set_open_inbox)
        try {
          const { response, data } = await podiumRequest(ctx, token, '/messages', { method: 'POST', body: JSON.stringify(payload) })
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumResource(data, 'message') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
    list_reviews: {
      name: 'List Reviews',
      description: 'List Podium reviews with cursor pagination',
      async execute(ctx, input) {
        const token = podiumToken(ctx)
        if (!token) return { data: null, error: 'Podium OAuth access token is required' }
        const query = new URLSearchParams({ limit: String(clampPageSize(input.limit, { fallback: 10, max: 100 })) })
        if (input.cursor) query.set('cursor', String(input.cursor))
        try {
          const { response, data } = await podiumRequest(ctx, token, `/reviews?${query.toString()}`)
          if (!response.ok) return podiumFailure(response, data)
          return { data: podiumPage(data, 'reviews') }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Podium request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = podiumToken(ctx)
    if (!token) return false
    try {
      const { response } = await podiumRequest(ctx, token, '/contacts?limit=1')
      return response.ok
    } catch (probeError) {
      recordProbeFailure('podium', probeError)
      return false
    }
  },
}

export default podiumConnector
