import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Workable ATS connector — uses an API key in the Authorization Bearer
 * header. The subdomain comes from the credential's `site` field
 * (e.g. "acme.workable.com"). API: https://workable.readme.io/
 *
 * Workable's v3 API includes the account subdomain in the URL path:
 * https://www.workable.com/api/v3/{subdomain}/candidates
 */
const WORKABLE_BASE = 'https://www.workable.com/api'

function workableCreds(ctx: ConnectorContext): { token: string; subdomain: string } {
  const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
  // Accept "acme.workable.com" (full host) or just "acme" (subdomain).
  const rawSite = String((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).subdomain || '')
  const subdomain = rawSite.replace(/\.workable\.com$/i, '').trim()
  return { token, subdomain }
}

function workableHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function missingSubdomain(): ConnectorResponse {
  return { data: null, error: 'Workable subdomain is required (set as "site" field, e.g. "acme.workable.com")' }
}

const workableConnector: ConnectorDefinition = {
  key: 'workable',
  name: 'Workable',
  operations: {
    list_candidates: {
      name: 'List Candidates',
      description: 'List candidates in the Workable account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, subdomain } = workableCreds(ctx)
        if (!token) return { data: null, error: 'Workable API key is required' }
        if (!subdomain) return missingSubdomain()
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.stage_id) params.set('stage_id', String(input.stage_id))
        try {
          const response = await fetchWithoutRedirects(`${WORKABLE_BASE}/v3/${encodeURIComponent(subdomain)}/candidates?${params.toString()}`, {
            method: 'GET',
            headers: workableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Workable API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { candidates: (data as Record<string, unknown>).candidates || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Workable request failed' } }
      },
    },
    get_candidate: {
      name: 'Get Candidate',
      description: 'Get a Workable candidate by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, subdomain } = workableCreds(ctx)
        if (!token) return { data: null, error: 'Workable API key is required' }
        if (!subdomain) return missingSubdomain()
        const candidateId = String(input.candidate_id || '')
        if (!candidateId) return { data: null, error: 'candidate_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${WORKABLE_BASE}/v3/${encodeURIComponent(subdomain)}/candidates/${encodeURIComponent(candidateId)}`, {
            method: 'GET',
            headers: workableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Workable API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { candidate: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Workable request failed' } }
      },
    },
    list_jobs: {
      name: 'List Jobs',
      description: 'List jobs in the Workable account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, subdomain } = workableCreds(ctx)
        if (!token) return { data: null, error: 'Workable API key is required' }
        if (!subdomain) return missingSubdomain()
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.page) params.set('page', String(input.page))
        if (input.state) params.set('state', String(input.state))
        try {
          const response = await fetchWithoutRedirects(`${WORKABLE_BASE}/v3/${encodeURIComponent(subdomain)}/jobs?${params.toString()}`, {
            method: 'GET',
            headers: workableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Workable API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { jobs: (data as Record<string, unknown>).jobs || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Workable request failed' } }
      },
    },
    create_candidate: {
      name: 'Create Candidate',
      description: 'Create a candidate in a Workable job. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, subdomain } = workableCreds(ctx)
        if (!token) return { data: null, error: 'Workable API key is required' }
        if (!subdomain) return missingSubdomain()
        const candidate: Record<string, unknown> = {}
        if (input.name) candidate.name = String(input.name)
        if (input.first_name) candidate.first_name = String(input.first_name)
        if (input.last_name) candidate.last_name = String(input.last_name)
        if (input.email) candidate.email = String(input.email)
        if (input.phone) candidate.phone = String(input.phone)
        if (input.headline) candidate.headline = String(input.headline)
        if (input.summary) candidate.summary = String(input.summary)
        if (input.source && typeof input.source === 'object') candidate.source = input.source
        if (Object.keys(candidate).length === 0) return { data: null, error: 'at least one candidate field is required (name, email, etc.)' }
        const body: Record<string, unknown> = { candidate }
        if (input.job_shortcode) body.job_shortcode = String(input.job_shortcode)
        if (input.stage) body.stage = String(input.stage)
        try {
          const response = await fetchWithoutRedirects(`${WORKABLE_BASE}/v3/${encodeURIComponent(subdomain)}/candidates`, {
            method: 'POST',
            headers: workableHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Workable API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { candidate: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Workable request failed' } }
      },
    },
    list_stages: {
      name: 'List Stages',
      description: 'List recruitment stages in the Workable account',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const { token, subdomain } = workableCreds(ctx)
        if (!token) return { data: null, error: 'Workable API key is required' }
        if (!subdomain) return missingSubdomain()
        try {
          const response = await fetchWithoutRedirects(`${WORKABLE_BASE}/v3/${encodeURIComponent(subdomain)}/stages`, {
            method: 'GET',
            headers: workableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Workable API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { stages: Array.isArray(data) ? data : ((data as Record<string, unknown>).stages || []) } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Workable request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { token, subdomain } = workableCreds(ctx)
    if (!token || !subdomain) return false
    try {
      const response = await fetchWithoutRedirects(`${WORKABLE_BASE}/v3/${encodeURIComponent(subdomain)}/jobs?limit=1`, {
        headers: workableHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('workable', probeError); return false }
  },
}

export default workableConnector
