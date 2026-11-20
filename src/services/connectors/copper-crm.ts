import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Copper CRM connector — uses Basic auth with the user's email as the
 * username and the API key as the password.
 * API: https://developer.copper.com/
 */
const COPPER_BASE = 'https://api.prosperworks.com'

function copperBasicAuth(ctx: ConnectorContext): string {
  const email = String(ctx.auth.username || ctx.auth.email || '')
  const apiKey = String(ctx.auth.apiKey || ctx.auth.password || '')
  if (!email || !apiKey) return ''
  return 'Basic ' + Buffer.from(`${email}:${apiKey}`).toString('base64')
}

function copperHeaders(auth: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: auth, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function copperError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  const errors = obj?.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const msg = (errors[0] as Record<string, unknown>).message
    if (typeof msg === 'string' && msg) return msg
  }
  return `Copper API error ${status}`
}

const copperCrmConnector: ConnectorDefinition = {
  key: 'copper_crm',
  name: 'Copper CRM',
  operations: {
    list_people: {
      name: 'List People',
      description: 'List people in Copper CRM',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const pageSize = clampPageSize(Number(input.page_size || 20), { fallback: 20, max: 200 })
        const body: Record<string, unknown> = { page_size: pageSize }
        if (input.page_number) body.page_number = Math.max(Math.trunc(Number(input.page_number)), 1)
        if (input.sort_by) body.sort_by = String(input.sort_by)
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/people/search`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { people: (data as Record<string, unknown>)._items || (data as Record<string, unknown>).people || data, meta: (data as Record<string, unknown>)._meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    get_person: {
      name: 'Get Person',
      description: 'Get a Copper CRM person by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const personId = String(input.person_id || '')
        if (!personId) return { data: null, error: 'person_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/people/${encodeURIComponent(personId)}`, {
            method: 'GET',
            headers: copperHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { person: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    create_person: {
      name: 'Create Person',
      description: 'Create a person in Copper CRM. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name }
        if (input.email) body.email = [{ email: String(input.email) }]
        if (input.emails && Array.isArray(input.emails)) body.email = input.emails
        if (input.phone) body.phone = [{ phone: String(input.phone) }]
        if (input.phones && Array.isArray(input.phones)) body.phone = input.phones
        if (input.company_id) body.company_id = Number(input.company_id)
        if (input.assignee_id) body.assignee_id = Number(input.assignee_id)
        if (input.title) body.title = String(input.title)
        if (input.custom_fields && typeof input.custom_fields === 'object') body.custom_fields = input.custom_fields
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/people`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { person: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    list_companies: {
      name: 'List Companies',
      description: 'List companies in Copper CRM',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const pageSize = clampPageSize(Number(input.page_size || 20), { fallback: 20, max: 200 })
        const body: Record<string, unknown> = { page_size: pageSize }
        if (input.page_number) body.page_number = Math.max(Math.trunc(Number(input.page_number)), 1)
        if (input.sort_by) body.sort_by = String(input.sort_by)
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/companies/search`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { companies: (data as Record<string, unknown>)._items || (data as Record<string, unknown>).companies || data, meta: (data as Record<string, unknown>)._meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    create_company: {
      name: 'Create Company',
      description: 'Create a company in Copper CRM. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name }
        if (input.website) body.website = String(input.website)
        if (input.assignee_id) body.assignee_id = Number(input.assignee_id)
        if (input.custom_fields && typeof input.custom_fields === 'object') body.custom_fields = input.custom_fields
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/companies`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { company: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    list_opportunities: {
      name: 'List Opportunities',
      description: 'List opportunities in Copper CRM',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const pageSize = clampPageSize(Number(input.page_size || 20), { fallback: 20, max: 200 })
        const body: Record<string, unknown> = { page_size: pageSize }
        if (input.page_number) body.page_number = Math.max(Math.trunc(Number(input.page_number)), 1)
        if (input.sort_by) body.sort_by = String(input.sort_by)
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/opportunities/search`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { opportunities: (data as Record<string, unknown>)._items || (data as Record<string, unknown>).opportunities || data, meta: (data as Record<string, unknown>)._meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    create_opportunity: {
      name: 'Create Opportunity',
      description: 'Create an opportunity in Copper CRM. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name }
        if (input.primary_contact_id) body.primary_contact_id = Number(input.primary_contact_id)
        if (input.company_id) body.company_id = Number(input.company_id)
        if (input.pipeline_id) body.pipeline_id = Number(input.pipeline_id)
        if (input.pipeline_stage_id) body.pipeline_stage_id = Number(input.pipeline_stage_id)
        if (input.monetary_value) body.monetary_value = Number(input.monetary_value)
        if (input.expected_close_date) body.expected_close_date = String(input.expected_close_date)
        if (input.custom_fields && typeof input.custom_fields === 'object') body.custom_fields = input.custom_fields
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/opportunities`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { opportunity: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
    list_activities: {
      name: 'List Activities',
      description: 'List activities in Copper CRM',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = copperBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Copper email and API key are required' }
        const pageSize = clampPageSize(Number(input.page_size || 20), { fallback: 20, max: 200 })
        const body: Record<string, unknown> = { page_size: pageSize }
        if (input.page_number) body.page_number = Math.max(Math.trunc(Number(input.page_number)), 1)
        try {
          const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/activities/search`, {
            method: 'POST',
            headers: copperHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: copperError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { activities: (data as Record<string, unknown>)._items || (data as Record<string, unknown>).activities || data, meta: (data as Record<string, unknown>)._meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Copper request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const auth = copperBasicAuth(ctx)
    if (!auth) return false
    try {
      const response = await fetchWithoutRedirects(`${COPPER_BASE}/developer_api/v1/account`, {
        headers: copperHeaders(auth),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('copper_crm', probeError); return false }
  },
}

export default copperCrmConnector
