import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * MailerLite connector — uses an API key in the X-Auth-Token header.
 * API: https://developers.mailerlite.com/
 */
const MAILERLITE_BASE = 'https://api.mailerlite.com'

function mailerliteToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function mailerliteHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { 'X-Auth-Token': token, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

const mailerliteConnector: ConnectorDefinition = {
  key: 'mailerlite',
  name: 'MailerLite',
  operations: {
    list_subscribers: {
      name: 'List Subscribers',
      description: 'List subscribers in the MailerLite account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mailerliteToken(ctx)
        if (!token) return { data: null, error: 'MailerLite API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.filter && typeof input.filter === 'object') {
          for (const [k, v] of Object.entries(input.filter as Record<string, unknown>)) {
            if (v !== undefined && v !== null && v !== '') params.set(`filter[${k}]`, String(v))
          }
        }
        try {
          const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/subscribers?${params.toString()}`, {
            method: 'GET',
            headers: mailerliteHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `MailerLite API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscribers: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'MailerLite request failed' } }
      },
    },
    create_subscriber: {
      name: 'Create Subscriber',
      description: 'Add a subscriber to MailerLite. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mailerliteToken(ctx)
        if (!token) return { data: null, error: 'MailerLite API key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = { email }
        if (input.name) body.name = String(input.name)
        if (input.fields && typeof input.fields === 'object') body.fields = input.fields
        if (input.groups && Array.isArray(input.groups)) body.groups = input.groups
        if (input.subscribed) body.subscribed = Boolean(input.subscribed)
        try {
          const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/subscribers`, {
            method: 'POST',
            headers: mailerliteHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `MailerLite API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscriber: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'MailerLite request failed' } }
      },
    },
    list_groups: {
      name: 'List Groups',
      description: 'List subscriber groups (segments) in MailerLite',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mailerliteToken(ctx)
        if (!token) return { data: null, error: 'MailerLite API key is required' }
        const limit = clampPageSize(Number(input.limit || 25), { fallback: 25, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/groups?${params.toString()}`, {
            method: 'GET',
            headers: mailerliteHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `MailerLite API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { groups: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'MailerLite request failed' } }
      },
    },
    add_subscriber_to_group: {
      name: 'Add Subscriber to Group',
      description: 'Add an existing (or new) subscriber to a group. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mailerliteToken(ctx)
        if (!token) return { data: null, error: 'MailerLite API key is required' }
        const groupId = String(input.group_id || '')
        if (!groupId) return { data: null, error: 'group_id is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = { email }
        if (input.name) body.name = String(input.name)
        if (input.fields && typeof input.fields === 'object') body.fields = input.fields
        try {
          const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/groups/${encodeURIComponent(groupId)}/subscribers`, {
            method: 'POST',
            headers: mailerliteHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `MailerLite API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscriber: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'MailerLite request failed' } }
      },
    },
    update_subscriber: {
      name: 'Update Subscriber',
      description: 'Update a MailerLite subscriber by ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mailerliteToken(ctx)
        if (!token) return { data: null, error: 'MailerLite API key is required' }
        const subscriberId = String(input.subscriber_id || '')
        if (!subscriberId) return { data: null, error: 'subscriber_id is required' }
        const body: Record<string, unknown> = {}
        if (input.email) body.email = String(input.email)
        if (input.name) body.name = String(input.name)
        if (input.fields && typeof input.fields === 'object') body.fields = input.fields
        if (input.groups && Array.isArray(input.groups)) body.groups = input.groups
        if (input.subscribed !== undefined) body.subscribed = Boolean(input.subscribed)
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (email, name, fields, groups, subscribed)' }
        try {
          const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/subscribers/${encodeURIComponent(subscriberId)}`, {
            method: 'PUT',
            headers: mailerliteHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `MailerLite API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscriber: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'MailerLite request failed' } }
      },
    },
    delete_subscriber: {
      name: 'Delete Subscriber',
      description: 'Delete a MailerLite subscriber by ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mailerliteToken(ctx)
        if (!token) return { data: null, error: 'MailerLite API key is required' }
        const subscriberId = String(input.subscriber_id || '')
        if (!subscriberId) return { data: null, error: 'subscriber_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/subscribers/${encodeURIComponent(subscriberId)}`, {
            method: 'DELETE',
            headers: mailerliteHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({}))
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `MailerLite API error ${response.status}`
            return { data: null, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: true, subscriber_id: subscriberId } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'MailerLite request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = mailerliteToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${MAILERLITE_BASE}/api/subscribers?limit=1`, {
        headers: mailerliteHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('mailerlite', probeError); return false }
  },
}

export default mailerliteConnector
