import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Constant Contact connector — uses OAuth2 (Bearer).
 * API: https://developer.constantcontact.com/api_reference
 */
const CTCT_BASE = 'https://api.cc.email/v3'

const constantContactConnector: ConnectorDefinition = {
  key: 'constant_contact',
  name: 'Constant Contact',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List Constant Contact contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Constant Contact OAuth access token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${CTCT_BASE}/contacts?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.[0] as Record<string, unknown> | undefined
            const errMsg = errArr && typeof errArr.error_message === 'string' ? errArr.error_message : `Constant Contact API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).contacts || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Constant Contact request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a Constant Contact contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Constant Contact OAuth access token is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = {
          email_address: { address: email, permission_to_send: 'implicit' },
          list_memberships: input.list_ids && Array.isArray(input.list_ids) ? input.list_ids : [],
        }
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.phone) body.phone = String(input.phone)
        try {
          const response = await fetchWithoutRedirects(`${CTCT_BASE}/contacts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Constant Contact API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Constant Contact request failed' } }
      },
    },
    list_lists: {
      name: 'List Lists',
      description: 'List Constant Contact contact lists',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Constant Contact OAuth access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${CTCT_BASE}/contact_lists`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Constant Contact API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lists: (data as Record<string, unknown>).lists || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Constant Contact request failed' } }
      },
    },
    list_campaigns: {
      name: 'List Email Campaigns',
      description: 'List Constant Contact email campaigns',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Constant Contact OAuth access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${CTCT_BASE}/emails?campaign_status=SENT`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Constant Contact API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { campaigns: (data as Record<string, unknown>).campaigns || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Constant Contact request failed' } }
      },
    },
    update_contact: {
      name: 'Update Contact',
      description: 'Update a Constant Contact contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Constant Contact OAuth access token is required' }
        const contactId = String(input.contact_id || '')
        if (!contactId) return { data: null, error: 'contact_id is required' }
        const body: Record<string, unknown> = {}
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.phone) body.phone = String(input.phone)
        if (input.email) body.email_address = { address: String(input.email), permission_to_send: 'implicit' }
        try {
          const response = await fetchWithoutRedirects(`${CTCT_BASE}/contacts/${encodeURIComponent(contactId)}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Constant Contact API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Constant Contact request failed' } }
      },
    },
    send_campaign: {
      name: 'Send Campaign',
      description: 'Schedule a Constant Contact email campaign for immediate send. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Constant Contact OAuth access token is required' }
        const campaignId = String(input.campaign_id || '')
        if (!campaignId) return { data: null, error: 'campaign_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${CTCT_BASE}/emails/${encodeURIComponent(campaignId)}/schedules`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ scheduled_iso: new Date().toISOString() }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Constant Contact API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { schedule: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Constant Contact request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${CTCT_BASE}/contact_lists?limit=1`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('constant_contact', probeError); return false }
  },
}

export default constantContactConnector
