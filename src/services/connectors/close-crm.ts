import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Close CRM connector — uses an API key as HTTP Basic auth (the API key is
 * the username, password is empty). API: https://developer.close.com/
 */
const CLOSE_BASE = 'https://api.close.com/api/v1'

function closeAuth(ctx: ConnectorContext): string {
  const apiKey = String(ctx.auth.apiKey || ctx.auth.username || ctx.auth.accessToken || '')
  return apiKey ? 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64') : ''
}

function closeHeaders(auth: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: auth, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

const closeCrmConnector: ConnectorDefinition = {
  key: 'close_crm',
  name: 'Close CRM',
  operations: {
    list_leads: {
      name: 'List Leads',
      description: 'List Close CRM leads',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ _limit: String(limit) })
        if (input.skip) params.set('_skip', String(input.skip))
        if (input.query) params.set('query', String(input.query))
        if (input.sort) params.set('_sort', String(input.sort))
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/lead/?${params.toString()}`, {
            method: 'GET',
            headers: closeHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { leads: (data as Record<string, unknown>).data || [], total_results: (data as Record<string, unknown>).total_results } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    get_lead: {
      name: 'Get Lead',
      description: 'Get a Close CRM lead by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const leadId = String(input.lead_id || '')
        if (!leadId) return { data: null, error: 'lead_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/lead/${encodeURIComponent(leadId)}/`, {
            method: 'GET',
            headers: closeHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { lead: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    create_lead: {
      name: 'Create Lead',
      description: 'Create a Close CRM lead. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const body: Record<string, unknown> = {}
        if (input.name) body.name = String(input.name)
        if (input.company) body.company = String(input.company)
        if (input.description) body.description = String(input.description)
        if (input.status_id) body.status_id = String(input.status_id)
        if (input.contacts && Array.isArray(input.contacts)) body.contacts = input.contacts
        if (input.custom && typeof input.custom === 'object') body.custom = input.custom
        if (input.url) body.url = String(input.url)
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/lead/`, {
            method: 'POST',
            headers: closeHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { lead: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    update_lead: {
      name: 'Update Lead',
      description: 'Update a Close CRM lead by ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const leadId = String(input.lead_id || '')
        if (!leadId) return { data: null, error: 'lead_id is required' }
        const body: Record<string, unknown> = {}
        if (input.name) body.name = String(input.name)
        if (input.company) body.company = String(input.company)
        if (input.description) body.description = String(input.description)
        if (input.status_id) body.status_id = String(input.status_id)
        if (input.contacts && Array.isArray(input.contacts)) body.contacts = input.contacts
        if (input.custom && typeof input.custom === 'object') body.custom = input.custom
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (name, company, description, status_id, contacts, custom)' }
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/lead/${encodeURIComponent(leadId)}/`, {
            method: 'PUT',
            headers: closeHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { lead: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    list_contacts: {
      name: 'List Contacts',
      description: 'List Close CRM contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ _limit: String(limit) })
        if (input.skip) params.set('_skip', String(input.skip))
        if (input.lead_id) params.set('lead_id', String(input.lead_id))
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/contact/?${params.toString()}`, {
            method: 'GET',
            headers: closeHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).data || [], total_results: (data as Record<string, unknown>).total_results } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a Close CRM contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const leadId = String(input.lead_id || '')
        if (!leadId) return { data: null, error: 'lead_id is required (the lead this contact belongs to)' }
        const body: Record<string, unknown> = { lead_id: leadId }
        if (input.name) body.name = String(input.name)
        if (input.title) body.title = String(input.title)
        if (input.email && typeof input.email === 'object') body.email = input.email
        if (input.phone && typeof input.phone === 'object') body.phone = input.phone
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/contact/`, {
            method: 'POST',
            headers: closeHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    list_activities: {
      name: 'List Activities',
      description: 'List Close CRM activities (calls, emails, notes, tasks)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ _limit: String(limit) })
        if (input.skip) params.set('_skip', String(input.skip))
        if (input.lead_id) params.set('lead_id', String(input.lead_id))
        if (input.activity_type) params.set('activity_type', String(input.activity_type))
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/activity/?${params.toString()}`, {
            method: 'GET',
            headers: closeHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { activities: (data as Record<string, unknown>).data || [], total_results: (data as Record<string, unknown>).total_results } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
    create_task: {
      name: 'Create Task',
      description: 'Create a task in Close CRM. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = closeAuth(ctx)
        if (!auth) return { data: null, error: 'Close CRM API key is required' }
        const body: Record<string, unknown> = {}
        if (input.text) body.text = String(input.text)
        if (input.lead_id) body.lead_id = String(input.lead_id)
        if (input.assignee_id) body.assignee_id = String(input.assignee_id)
        if (input.due_date) body.due_date = String(input.due_date)
        if (input.is_complete !== undefined) body.is_complete = Boolean(input.is_complete)
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one task field is required (text, lead_id, assignee_id, due_date)' }
        try {
          const response = await fetchWithoutRedirects(`${CLOSE_BASE}/task/`, {
            method: 'POST',
            headers: closeHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.error === 'string' ? String((data as Record<string, unknown>).error) : `Close CRM API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { task: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Close CRM request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const auth = closeAuth(ctx)
    if (!auth) return false
    try {
      const response = await fetchWithoutRedirects(`${CLOSE_BASE}/me/`, {
        headers: closeHeaders(auth),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('close_crm', probeError); return false }
  },
}

export default closeCrmConnector
