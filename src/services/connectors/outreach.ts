import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Outreach connector — uses an OAuth2 Bearer access token.
 * API: https://api.outreach.io/api/v2/docs
 */
const OUTREACH_BASE = 'https://api.outreach.io'

function outreachToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function outreachHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.api+json' }
  if (json) headers['Content-Type'] = 'application/vnd.api+json'
  return headers
}

function outreachError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  const errors = obj?.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const first = errors[0] as Record<string, unknown>
    if (typeof first.detail === 'string' && first.detail) return first.detail
    if (typeof first.title === 'string' && first.title) return first.title
  }
  if (obj?.message && typeof obj.message === 'string') return obj.message
  return `Outreach API error ${status}`
}

const outreachConnector: ConnectorDefinition = {
  key: 'outreach',
  name: 'Outreach',
  operations: {
    list_prospects: {
      name: 'List Prospects',
      description: 'List prospects in Outreach',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ 'page[size]': String(perPage) })
        if (input.page_number) params.set('page[number]', String(input.page_number))
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/prospects?${params.toString()}`, {
            method: 'GET',
            headers: outreachHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { prospects: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta || {}, links: (data as Record<string, unknown>).links || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    get_prospect: {
      name: 'Get Prospect',
      description: 'Get an Outreach prospect by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const prospectId = String(input.prospect_id || '')
        if (!prospectId) return { data: null, error: 'prospect_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/prospects/${encodeURIComponent(prospectId)}`, {
            method: 'GET',
            headers: outreachHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { prospect: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    create_prospect: {
      name: 'Create Prospect',
      description: 'Create a prospect in Outreach. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const attrs: Record<string, unknown> = {}
        if (input.first_name) attrs.firstName = String(input.first_name)
        if (input.last_name) attrs.lastName = String(input.last_name)
        if (input.email) attrs.email = [{ value: String(input.email), category: 'work' }]
        if (input.emails && Array.isArray(input.emails)) attrs.email = input.emails
        if (input.home_phone) attrs.homePhone = [{ value: String(input.home_phone), category: 'work' }]
        if (input.mobile_phone) attrs.mobilePhone = [{ value: String(input.mobile_phone), category: 'mobile' }]
        if (input.company_name) attrs.company = String(input.company_name)
        if (input.title) attrs.title = String(input.title)
        if (input.custom && typeof input.custom === 'object') {
          for (const [k, v] of Object.entries(input.custom as Record<string, unknown>)) attrs[`custom${k}`] = v
        }
        const body = { data: { type: 'prospect', attributes: attrs } }
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/prospects`, {
            method: 'POST',
            headers: outreachHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { prospect: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    update_prospect: {
      name: 'Update Prospect',
      description: 'Update a prospect in Outreach. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const prospectId = String(input.prospect_id || '')
        if (!prospectId) return { data: null, error: 'prospect_id is required' }
        const attrs: Record<string, unknown> = {}
        if (input.first_name) attrs.firstName = String(input.first_name)
        if (input.last_name) attrs.lastName = String(input.last_name)
        if (input.email) attrs.email = [{ value: String(input.email), category: 'work' }]
        if (input.home_phone) attrs.homePhone = [{ value: String(input.home_phone), category: 'work' }]
        if (input.mobile_phone) attrs.mobilePhone = [{ value: String(input.mobile_phone), category: 'mobile' }]
        if (input.company_name) attrs.company = String(input.company_name)
        if (input.title) attrs.title = String(input.title)
        if (Object.keys(attrs).length === 0) return { data: null, error: 'at least one updatable field is required (first_name, last_name, email, home_phone, mobile_phone, company_name, title)' }
        const body = { data: { type: 'prospect', id: prospectId, attributes: attrs } }
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/prospects/${encodeURIComponent(prospectId)}`, {
            method: 'PATCH',
            headers: outreachHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { prospect: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    list_sequences: {
      name: 'List Sequences',
      description: 'List Outreach sequences',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ 'page[size]': String(perPage) })
        if (input.page_number) params.set('page[number]', String(input.page_number))
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/sequences?${params.toString()}`, {
            method: 'GET',
            headers: outreachHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { sequences: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta || {}, links: (data as Record<string, unknown>).links || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    list_accounts: {
      name: 'List Accounts',
      description: 'List Outreach accounts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ 'page[size]': String(perPage) })
        if (input.page_number) params.set('page[number]', String(input.page_number))
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/accounts?${params.toString()}`, {
            method: 'GET',
            headers: outreachHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { accounts: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta || {}, links: (data as Record<string, unknown>).links || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    create_account: {
      name: 'Create Account',
      description: 'Create an account in Outreach. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const attrs: Record<string, unknown> = { name }
        if (input.domain) attrs.domain = String(input.domain)
        if (input.company_size) attrs.companySize = Number(input.company_size)
        if (input.industry) attrs.industry = String(input.industry)
        if (input.website) attrs.websiteUrl = [{ value: String(input.website), category: 'work' }]
        if (input.locality) attrs.locality = String(input.locality)
        const body = { data: { type: 'account', attributes: attrs } }
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/accounts`, {
            method: 'POST',
            headers: outreachHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { account: (data as Record<string, unknown>).data || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
    list_tasks: {
      name: 'List Tasks',
      description: 'List Outreach tasks',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = outreachToken(ctx)
        if (!token) return { data: null, error: 'Outreach access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ 'page[size]': String(perPage) })
        if (input.page_number) params.set('page[number]', String(input.page_number))
        try {
          const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/tasks?${params.toString()}`, {
            method: 'GET',
            headers: outreachHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: outreachError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { tasks: (data as Record<string, unknown>).data || [], meta: (data as Record<string, unknown>).meta || {}, links: (data as Record<string, unknown>).links || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Outreach request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = outreachToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${OUTREACH_BASE}/api/v2/prospects?page[size]=1`, {
        headers: outreachHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('outreach', probeError); return false }
  },
}

export default outreachConnector
