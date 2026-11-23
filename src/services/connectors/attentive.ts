import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

const ATTENTIVE_BASE = 'https://api.attentivemobile.com'

function attentiveToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function attentiveHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function attentiveError(data: unknown, status: number): string {
  const root = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
  return typeof root.message === 'string' ? root.message : typeof root.error === 'string' ? root.error : `Attentive API error ${status}`
}

function validE164(value: unknown): boolean {
  return typeof value === 'string' && /^\+[1-9]\d{1,14}$/.test(value.trim())
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

async function attentiveRequest(
  ctx: ConnectorContext,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: unknown }> {
  const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}${path}`, {
    ...init,
    headers: { ...attentiveHeaders(token, Boolean(init.body)), ...(init.headers as Record<string, string> | undefined) },
    signal: init.signal || ctx.signal || AbortSignal.timeout(30_000),
  })
  return { response, data: await readBoundedJson(response) }
}

function attentiveFailure(response: Response, data: unknown): ConnectorResponse {
  return {
    data,
    error: attentiveError(data, response.status),
    ...providerStatusFields(response.status, response.headers.get('retry-after')),
  }
}

const attentiveConnector: ConnectorDefinition = {
  key: 'attentive',
  name: 'Attentive',
  operations: {
    get_subscriptions: {
      name: 'Get Subscriber Subscriptions',
      description: 'Check a subscriber’s eligibility and subscription channels by phone or email',
      async execute(ctx, input) {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key or OAuth access token is required' }
        const phone = String(input.phone || '').trim()
        const email = String(input.email || '').trim()
        if (!phone && !email) return { data: null, error: 'phone or email is required' }
        if (phone && !validE164(phone)) return { data: null, error: 'phone must use E.164 format' }
        const query = new URLSearchParams()
        if (phone) query.set('phone', phone)
        if (email) query.set('email', email)
        try {
          const { response, data } = await attentiveRequest(ctx, token, `/v1/subscriptions?${query.toString()}`)
          if (!response.ok) return attentiveFailure(response, data)
          return { data: { subscriptions: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Attentive request failed' }
        }
      },
    },
    upsert_subscriber: {
      name: 'Create or Update Subscriber',
      description: 'Create or update subscriber attributes and consent subscriptions. Opt-in actions require a valid sign-up source and consent. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key or OAuth access token is required' }
        const identifiers = isRecord(input.identifiers) ? { ...input.identifiers } : {}
        if (input.phone) identifiers.phone = String(input.phone).trim()
        if (input.email) identifiers.email = String(input.email).trim()
        if (identifiers.phone !== undefined && !validE164(identifiers.phone)) return { data: null, error: 'phone must use E.164 format' }
        if (Object.keys(identifiers).length === 0) return { data: null, error: 'phone, email, or identifiers is required' }
        const attributes = isRecord(input.attributes) ? input.attributes : {}
        const subscriptions = Array.isArray(input.subscriptions) ? input.subscriptions : []
        for (const subscription of subscriptions) {
          if (!isRecord(subscription) || typeof subscription.signUpSourceId !== 'string' || !subscription.signUpSourceId.trim()) {
            return { data: null, error: 'each subscription requires signUpSourceId' }
          }
          if (!['TEXT', 'EMAIL'].includes(String(subscription.channel))) {
            return { data: null, error: 'subscription channel must be TEXT or EMAIL' }
          }
        }
        const body: Record<string, unknown> = { identifiers, attributes }
        if (subscriptions.length > 0) body.subscriptions = subscriptions
        try {
          const { response, data } = await attentiveRequest(ctx, token, '/v2/user/attributes', { method: 'POST', body: JSON.stringify(body) })
          if (!response.ok) return attentiveFailure(response, data)
          return { data: { result: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Attentive request failed' }
        }
      },
    },
    send_event: {
      name: 'Send Custom Event',
      description: 'Send a user action to Attentive Custom Events for segment and journey triggers. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key or OAuth access token is required' }
        const type = String(input.type || input.event_type || '').trim()
        if (!type) return { data: null, error: 'type is required' }
        if (/["'(){}[\]\\|,]/.test(type)) return { data: null, error: 'type contains characters not supported by Attentive Custom Events' }
        const user = isRecord(input.user) ? { ...input.user } : {}
        if (input.phone) user.phone = String(input.phone).trim()
        if (input.email) user.email = String(input.email).trim()
        if (user.phone !== undefined && !validE164(user.phone)) return { data: null, error: 'user.phone must use E.164 format' }
        if (input.client_user_id) user.clientUserId = String(input.client_user_id)
        if (!user.phone && !user.email && !user.clientUserId && !isRecord(user.customIdentifiers)) {
          return { data: null, error: 'user must include phone, email, clientUserId, or customIdentifiers' }
        }
        const properties = isRecord(input.properties) ? input.properties : {}
        if (Object.keys(properties).some(key => [`"`, '{', '}', '[', ']', '\\', '|'].some(character => key.includes(character)))) {
          return { data: null, error: 'properties contains a key with characters not supported by Attentive Custom Events' }
        }
        const body: Record<string, unknown> = { type, user, properties }
        if (input.external_event_id) body.externalEventId = String(input.external_event_id)
        if (input.occurred_at) {
          const occurredAt = String(input.occurred_at)
          if (!Number.isFinite(Date.parse(occurredAt)) || !/(Z|[+-]\d{2}:?\d{2})$/.test(occurredAt)) return { data: null, error: 'occurred_at must be an RFC 3339 timestamp with a UTC offset' }
          body.occurredAt = occurredAt
        }
        try {
          const { response, data } = await attentiveRequest(ctx, token, '/v1/events/custom', { method: 'POST', body: JSON.stringify(body) })
          if (!response.ok) return attentiveFailure(response, data)
          return { data: { result: data ?? { accepted: true } } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Attentive event request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = attentiveToken(ctx)
    if (!token) return false
    try {
      const { response } = await attentiveRequest(ctx, token, '/v1/me')
      return response.ok
    } catch (probeError) {
      recordProbeFailure('attentive', probeError)
      return false
    }
  },
}

export default attentiveConnector
