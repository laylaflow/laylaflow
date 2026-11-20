import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Typeform workflow connector — lets a FlowPilot workflow read submitted
 * Typeform responses (used in #73 — AI resume screener triggered by a
 * Typeform job-application form).
 *
 * Auth: a Personal Access Token (Bearer). The customer generates it in
 * Typeform's account settings and stores it as the connector credential
 * (api_key auth type). API: https://www.typeform.com/developers/api/
 *
 * Operations cover the 150-template library's needs: get_form,
 * list_forms, get_responses, get_response.
 */
const typeformConnector: ConnectorDefinition = {
  key: 'typeform',
  name: 'Typeform',
  operations: {
    get_form: {
      name: 'Get Form',
      description: 'Get a single Typeform form definition by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Typeform personal access token is required' }
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.typeform.com/forms/${encodeURIComponent(formId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.description as string
            return { data: null, error: msg || `Typeform API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Typeform request failed' }
        }
      },
    },
    list_forms: {
      name: 'List Forms',
      description: 'List the customer\'s Typeform forms (max 200 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Typeform personal access token is required' }
        const page_size = clampPageSize(input.page_size || input.pageSize, { fallback: 50, max: 200 })
        const params = new URLSearchParams({ page: '1', page_size: String(page_size) })
        if (input.search) params.set('search', String(input.search))

        try {
          const response = await fetchWithoutRedirects(`https://api.typeform.com/forms?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.description as string
            return { data: null, error: msg || `Typeform API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { forms: (data as Record<string, unknown>).items || [], total_items: (data as Record<string, unknown>).total_items, page_count: (data as Record<string, unknown>).page_count } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Typeform request failed' }
        }
      },
    },
    get_responses: {
      name: 'List Responses',
      description: 'List submitted responses for a Typeform form (max 1000 per page; supports since and until date filters)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Typeform personal access token is required' }
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required' }
        const page_size = clampPageSize(input.page_size || input.pageSize, { fallback: 25, max: 1000 })
        const params = new URLSearchParams({ page_size: String(page_size) })
        if (input.since) params.set('since', String(input.since))
        if (input.until) params.set('until', String(input.until))
        if (input.completed) params.set('completed', String(input.completed))

        try {
          const response = await fetchWithoutRedirects(`https://api.typeform.com/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.description as string
            return { data: null, error: msg || `Typeform API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { responses: (data as Record<string, unknown>).items || [], total_items: (data as Record<string, unknown>).total_items, page_count: (data as Record<string, unknown>).page_count } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Typeform request failed' }
        }
      },
    },
    get_response: {
      name: 'Get Response',
      description: 'Get a single Typeform response by id (the token returned when the form was submitted)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Typeform personal access token is required' }
        const responseId = String(input.response_id || '')
        if (!responseId) return { data: null, error: 'response_id is required' }
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required (the form the response was submitted against)' }

        try {
          const response = await fetchWithoutRedirects(`https://api.typeform.com/forms/${encodeURIComponent(formId)}/responses?token=${encodeURIComponent(responseId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.description as string
            return { data: null, error: msg || `Typeform API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const items = (data as Record<string, unknown>).items as unknown[] | undefined
          return { data: items && items.length > 0 ? items[0] : null }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Typeform request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.typeform.com/me', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('typeform', probeError)
      return false
    }
  },
}

export default typeformConnector
