import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Intercom connector — uses OAuth2 or API key (Bearer) with Intercom API.
 * API: https://developers.intercom.com/docs/references/
 */
const INTERCOM_BASE = 'https://api.intercom.io'

const intercomConnector: ConnectorDefinition = {
  key: 'intercom',
  name: 'Intercom',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List Intercom contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Intercom access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 60 })
        try {
          const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/contacts?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 ? String((errors[0] as Record<string, unknown>).message || '') : `Intercom API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Intercom request failed' } }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get an Intercom contact by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Intercom access token is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/contacts/${encodeURIComponent(contactId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Intercom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Intercom request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create an Intercom contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Intercom access token is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = { role: String(input.role || 'user'), email }
        if (input.name) body.name = String(input.name)
        if (input.phone) body.phone = String(input.phone)
        try {
          const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/contacts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Intercom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Intercom request failed' } }
      },
    },
    list_conversations: {
      name: 'List Conversations',
      description: 'List Intercom conversations',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Intercom access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 60 })
        try {
          const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/conversations?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Intercom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { conversations: (data as Record<string, unknown>).conversations || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Intercom request failed' } }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Send a message to a contact from an admin. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Intercom access token is required' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const adminId = String(input.admin_id || '')
        if (!adminId) return { data: null, error: 'admin_id is required' }
        const payload = {
          message_type: 'inapp',
          type: 'admin',
          admin_id: adminId,
          body,
          conversation_id: input.conversation_id ? String(input.conversation_id) : undefined,
          to: { type: 'contact', id: contactId },
        }
        try {
          const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Intercom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Intercom request failed' } }
      },
    },
    list_companies: {
      name: 'List Companies',
      description: 'List Intercom companies',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Intercom access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/companies`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Intercom API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { companies: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Intercom request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${INTERCOM_BASE}/me`, {
        headers: { Authorization: `Bearer ${token}`, 'Intercom-Version': '2.10', Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('intercom', probeError); return false }
  },
}

export default intercomConnector
