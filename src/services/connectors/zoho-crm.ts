import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Zoho CRM connector — uses OAuth2 access tokens + Zoho API base per DC.
 * The data center (zoho.com/zoho.eu/zoho.in/zoho.com.au/zoho.sa) is determined
 * from the credential's `region` field; default is `.com`.
 * API: https://www.zoho.com/crm/developer/docs/api/
 */
export function zohoBase(ctx: ConnectorContext): string {
  const region = String((ctx.auth as Record<string, unknown>).region || (ctx.auth as Record<string, unknown>).dc || 'com')
  switch (region) {
    case 'eu': return 'https://www.zohoapis.eu'
    case 'in': return 'https://www.zohoapis.in'
    case 'au': return 'https://www.zohoapis.com.au'
    case 'sa': return 'https://www.zohoapis.sa'
    case 'com':
    default: return 'https://www.zohoapis.com'
  }
}

const zohoCrmConnector: ConnectorDefinition = {
  key: 'zoho_crm',
  name: 'Zoho CRM',
  operations: {
    list_leads: {
      name: 'List Leads',
      description: 'List Zoho CRM leads',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho OAuth access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 200 })
        try {
          const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Leads?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Zoho CRM API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { leads: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho CRM request failed' } }
      },
    },
    get_lead: {
      name: 'Get Lead',
      description: 'Get a Zoho CRM lead by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho OAuth access token is required' }
        const leadId = String(input.lead_id || '')
        if (!leadId) return { data: null, error: 'lead_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Leads/${encodeURIComponent(leadId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Zoho CRM API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lead: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho CRM request failed' } }
      },
    },
    create_lead: {
      name: 'Create Lead',
      description: 'Create a Zoho CRM lead. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho OAuth access token is required' }
        const lastName = String(input.last_name || '')
        if (!lastName) return { data: null, error: 'last_name is required' }
        const lead: Record<string, unknown> = { Last_Name: lastName }
        if (input.first_name) lead.First_Name = String(input.first_name)
        if (input.email) lead.Email = String(input.email)
        if (input.phone) lead.Phone = String(input.phone)
        if (input.company) lead.Company = String(input.company)
        try {
          const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Leads`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ data: [lead] }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Zoho CRM API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lead: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho CRM request failed' } }
      },
    },
    list_contacts: {
      name: 'List Contacts',
      description: 'List Zoho CRM contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho OAuth access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 200 })
        try {
          const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Contacts?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Zoho CRM API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { contacts: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho CRM request failed' } }
      },
    },
    list_deals: {
      name: 'List Deals',
      description: 'List Zoho CRM deals',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho OAuth access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 200 })
        try {
          const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Deals?per_page=${perPage}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Zoho CRM API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { deals: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho CRM request failed' } }
      },
    },
    update_lead: {
      name: 'Update Lead',
      description: 'Update a Zoho CRM lead. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Zoho OAuth access token is required' }
        const leadId = String(input.lead_id || '')
        if (!leadId) return { data: null, error: 'lead_id is required' }
        const lead: Record<string, unknown> = { id: leadId }
        if (input.first_name) lead.First_Name = String(input.first_name)
        if (input.last_name) lead.Last_Name = String(input.last_name)
        if (input.email) lead.Email = String(input.email)
        if (input.phone) lead.Phone = String(input.phone)
        if (input.company) lead.Company = String(input.company)
        try {
          const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Leads`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ data: [lead] }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Zoho CRM API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lead: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Zoho CRM request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${zohoBase(ctx)}/crm/v2/Leads?per_page=1`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('zoho_crm', probeError); return false }
  },
}

export default zohoCrmConnector
