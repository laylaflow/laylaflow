import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * GetResponse connector — uses the API key in the `X-Auth-Token` header
 * with the prefix `api-key ` (i.e. `X-Auth-Token: api-key {token}`).
 * API: https://apidocs.getresponse.com/v3
 */
const GETRESPONSE_BASE = 'https://api.getresponse.com/v3'

function getresponseToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function getresponseHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { 'X-Auth-Token': `api-key ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function getresponseError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.errorDescription && typeof obj.errorDescription === 'string') return obj.errorDescription
  if (obj?.error && typeof obj.error === 'string') return obj.error
  if (obj?.code && typeof obj.code === 'string') return obj.code
  return `GetResponse API error ${status}`
}

const getresponseConnector: ConnectorDefinition = {
  key: 'getresponse',
  name: 'GetResponse',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in GetResponse',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 500 })
        const params = new URLSearchParams({ perPage: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        if (input.campaign_id) params.set('campaignId', String(input.campaign_id))
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/contacts?${params.toString()}`, {
            method: 'GET',
            headers: getresponseHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: Array.isArray(data) ? data : (data as Record<string, unknown>).contacts || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a GetResponse contact by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/contacts/${encodeURIComponent(contactId)}`, {
            method: 'GET',
            headers: getresponseHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a contact in GetResponse. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const campaignId = String(input.campaign_id || '')
        if (!campaignId) return { data: null, error: 'campaign_id is required' }
        const body: Record<string, unknown> = { email, campaign: { campaignId } }
        if (input.name) body.name = String(input.name)
        if (input.day_of_cycle !== undefined) body.dayOfCycle = Number(input.day_of_cycle)
        if (input.scoring !== undefined) body.scoring = Number(input.scoring)
        if (input.custom_fields && typeof input.custom_fields === 'object') {
          const list: Record<string, unknown>[] = []
          for (const [k, v] of Object.entries(input.custom_fields as Record<string, unknown>)) list.push({ customFieldId: k, value: [String(v)] })
          body.customFieldValues = list
        }
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/contacts`, {
            method: 'POST',
            headers: getresponseHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    list_campaigns: {
      name: 'List Campaigns',
      description: 'List GetResponse campaigns',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/campaigns`, {
            method: 'GET',
            headers: getresponseHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { campaigns: Array.isArray(data) ? data : (data as Record<string, unknown>).campaigns || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    list_newsletters: {
      name: 'List Newsletters',
      description: 'List GetResponse newsletters',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/newsletters`, {
            method: 'GET',
            headers: getresponseHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { newsletters: Array.isArray(data) ? data : (data as Record<string, unknown>).newsletters || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    send_newsletter: {
      name: 'Send Newsletter',
      description: 'Send a GetResponse newsletter. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const campaignId = String(input.campaign_id || '')
        if (!campaignId) return { data: null, error: 'campaign_id is required' }
        const body: Record<string, unknown> = {
          name,
          subject,
          campaign: { campaignId },
          content: input.content && typeof input.content === 'object' ? input.content : { html: String(input.html || '') },
        }
        if (input.from_field && typeof input.from_field === 'object') body.fromField = input.from_field
        if (input.reply_to && typeof input.reply_to === 'object') body.replyTo = input.reply_to
        if (input.send_settings && typeof input.send_settings === 'object') body.sendSettings = input.send_settings
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/newsletters`, {
            method: 'POST',
            headers: getresponseHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { newsletter: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    list_autoresponders: {
      name: 'List Autoresponders',
      description: 'List GetResponse autoresponders',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/autoresponders`, {
            method: 'GET',
            headers: getresponseHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { autoresponders: Array.isArray(data) ? data : (data as Record<string, unknown>).autoresponders || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
    update_contact: {
      name: 'Update Contact',
      description: 'Update a GetResponse contact by ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = getresponseToken(ctx)
        if (!token) return { data: null, error: 'GetResponse API key is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const body: Record<string, unknown> = {}
        if (input.name) body.name = String(input.name)
        if (input.campaign_id) body.campaign = { campaignId: String(input.campaign_id) }
        if (input.scoring !== undefined) body.scoring = Number(input.scoring)
        if (input.day_of_cycle !== undefined) body.dayOfCycle = Number(input.day_of_cycle)
        if (input.custom_fields && typeof input.custom_fields === 'object') {
          const list: Record<string, unknown>[] = []
          for (const [k, v] of Object.entries(input.custom_fields as Record<string, unknown>)) list.push({ customFieldId: k, value: [String(v)] })
          body.customFieldValues = list
        }
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (name, campaign_id, scoring, day_of_cycle, custom_fields)' }
        try {
          const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/contacts/${encodeURIComponent(contactId)}`, {
            method: 'POST',
            headers: getresponseHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: getresponseError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GetResponse request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = getresponseToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${GETRESPONSE_BASE}/campaigns`, {
        headers: getresponseHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('getresponse', probeError); return false }
  },
}

export default getresponseConnector
