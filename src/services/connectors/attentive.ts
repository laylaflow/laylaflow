import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Attentive connector — SMS marketing platform. The Project API key is sent
 * in the Authorization Bearer header.
 * API: https://docs.attentivemobile.com/reference
 */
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
  const root = data as Record<string, unknown> | null
  const message = root?.message
  if (typeof message === 'string' && message) return message
  const errors = root?.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const first = (errors[0] as Record<string, unknown>).message
    if (typeof first === 'string' && first) return first
  }
  return `Attentive API error ${status}`
}

const attentiveConnector: ConnectorDefinition = {
  key: 'attentive',
  name: 'Attentive',
  operations: {
    list_subscribers: {
      name: 'List Subscribers',
      description: 'List subscribers in the Attentive account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.cursor) params.set('cursor', String(input.cursor))
        try {
          const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/subscribers?${params.toString()}`, {
            method: 'GET',
            headers: attentiveHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: attentiveError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { subscribers: root.subscribers || root.data || [], meta: root.meta || root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Attentive request failed' }
        }
      },
    },
    create_subscriber: {
      name: 'Create Subscriber',
      description: 'Add a subscriber to Attentive. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key is required' }
        const phone = String(input.phone || '')
        if (!phone) return { data: null, error: 'phone is required (E.164 format, e.g. +15551234567)' }
        const body: Record<string, unknown> = { subscribers: [{ phone, ...input.email ? { email: String(input.email) } : {}, ...input.first_name ? { firstName: String(input.first_name) } : {}, ...input.last_name ? { lastName: String(input.last_name) } : {}, ...input.custom_fields && typeof input.custom_fields === 'object' ? { customFields: input.custom_fields } : {} }] }
        if (input.sign_up_source_id) (body.subscribers as Array<Record<string, unknown>>)[0].signUpSourceId = String(input.sign_up_source_id)
        if (input.subscribe) (body.subscribers as Array<Record<string, unknown>>)[0].subscribe = Boolean(input.subscribe)
        try {
          const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/subscribers`, {
            method: 'POST',
            headers: attentiveHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: attentiveError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscriber: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Attentive request failed' }
        }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Send an SMS message to a subscriber. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key is required' }
        const subscribers = input.subscribers
        if (!Array.isArray(subscribers) || subscribers.length === 0) return { data: null, error: 'subscribers (array of subscriber identifiers) is required' }
        const body: Record<string, unknown> = { subscribers }
        if (input.campaign_id) body.campaignId = String(input.campaign_id)
        if (input.content) body.content = String(input.content)
        if (input.media_url) body.mediaUrl = String(input.media_url)
        try {
          const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/messages`, {
            method: 'POST',
            headers: attentiveHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: attentiveError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Attentive request failed' }
        }
      },
    },
    list_campaigns: {
      name: 'List Campaigns',
      description: 'List Attentive campaigns',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/campaigns?${params.toString()}`, {
            method: 'GET',
            headers: attentiveHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: attentiveError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { campaigns: root.campaigns || root.data || [], meta: root.meta || root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Attentive request failed' }
        }
      },
    },
    get_subscriber: {
      name: 'Get Subscriber',
      description: 'Get a single Attentive subscriber by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = attentiveToken(ctx)
        if (!token) return { data: null, error: 'Attentive API key is required' }
        const subscriberId = String(input.subscriber_id || input.id || '')
        if (!subscriberId) return { data: null, error: 'subscriber_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/subscribers/${encodeURIComponent(subscriberId)}`, {
            method: 'GET',
            headers: attentiveHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: attentiveError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscriber: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Attentive request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = attentiveToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${ATTENTIVE_BASE}/v1/subscribers?limit=1`, {
        headers: attentiveHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('attentive', probeError)
      return false
    }
  },
}

export default attentiveConnector
