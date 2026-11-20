import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Facebook Lead Ads workflow connector (via Meta Graph API) — lets a
 * FlowPilot workflow read leads captured by Facebook lead-form ads (used
 * in #2 — Facebook/Instagram Lead Ad to CRM & Sales Rep Alert).
 *
 * Auth: a Meta Graph API access token (Bearer) plus a Page id. The customer
 * stores them on the connector credential (accessToken, page_id). API:
 * https://developers.facebook.com/docs/marketing-api/
 *
 * Operations: get_lead, list_leads, get_leadgen_form, list_leadgen_forms.
 */
const facebookLeadAdsConnector: ConnectorDefinition = {
  key: 'facebook_lead_ads',
  name: 'Facebook Lead Ads',
  operations: {
    get_lead: {
      name: 'Get Lead',
      description: 'Get a single Facebook lead by id (includes the form answers)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'Facebook (Meta Graph API) access token is required' }
        const leadId = String(input.lead_id || '')
        if (!leadId) return { data: null, error: 'lead_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(leadId)}?fields=id,created_time,field_data&access_token=${encodeURIComponent(token)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Facebook API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Facebook request failed' }
        }
      },
    },
    list_leads: {
      name: 'List Leads',
      description: 'List leads for a Facebook lead-gen form (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'Facebook (Meta Graph API) access token is required' }
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required (the Facebook lead-gen form id)' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
        const params = new URLSearchParams({ fields: 'id,created_time,field_data', limit: String(limit), access_token: token })

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(formId)}/leads?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Facebook API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { leads: (data as Record<string, unknown>).data || [], paging: (data as Record<string, unknown>).paging } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Facebook request failed' }
        }
      },
    },
    get_leadgen_form: {
      name: 'Get Lead-Gen Form',
      description: 'Get a single Facebook lead-gen form by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'Facebook (Meta Graph API) access token is required' }
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(formId)}?fields=id,name,locale,status,created_time&access_token=${encodeURIComponent(token)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Facebook API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Facebook request failed' }
        }
      },
    },
    list_leadgen_forms: {
      name: 'List Lead-Gen Forms',
      description: 'List lead-gen forms for a Facebook Page (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
        if (!token) return { data: null, error: 'Facebook (Meta Graph API) access token is required' }
        const pageId = String(input.page_id || (ctx.auth as Record<string, unknown>).page_id || '')
        if (!pageId) return { data: null, error: 'page_id is required (the Facebook Page id)' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
        const params = new URLSearchParams({ fields: 'id,name,locale,status,created_time', limit: String(limit), access_token: token })

        try {
          const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/leadgen_forms?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: ((data as Record<string, unknown>)?.error as Record<string, unknown>)?.message as string || `Facebook API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { forms: (data as Record<string, unknown>).data || [], paging: (data as Record<string, unknown>).paging } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Facebook request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String((ctx.auth as Record<string, unknown>).accessToken || (ctx.auth as Record<string, unknown>).access_token || ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).token || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`https://graph.facebook.com/v21.0/me?access_token=${encodeURIComponent(token)}`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('facebook_lead_ads', probeError)
      return false
    }
  },
}

export default facebookLeadAdsConnector
