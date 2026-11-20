import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Greenhouse ATS connector — uses API key (HTTP Basic with the API key
 * as the username and empty password) or Harvest OAuth2 (Bearer).
 * API: https://developers.greenhouse.io/harvest.html
 */
const GREENHOUSE_BASE = 'https://harvest.greenhouse.io/v1'

const greenhouseConnector: ConnectorDefinition = {
  key: 'greenhouse',
  name: 'Greenhouse',
  operations: {
    list_candidates: {
      name: 'List Candidates',
      description: 'List Greenhouse candidates',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const token = String(ctx.auth.accessToken || '')
        if (!apiKey && !token) return { data: null, error: 'Greenhouse API key or OAuth token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 500 })
        try {
          const headers = token
            ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
            : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' }
          const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/candidates?per_page=${perPage}`, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Greenhouse API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { candidates: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Greenhouse request failed' } }
      },
    },
    get_candidate: {
      name: 'Get Candidate',
      description: 'Get a Greenhouse candidate by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const token = String(ctx.auth.accessToken || '')
        if (!apiKey && !token) return { data: null, error: 'Greenhouse API key or OAuth token is required' }
        const candidateId = String(input.candidate_id || '')
        if (!candidateId) return { data: null, error: 'candidate_id is required' }
        try {
          const headers = token
            ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
            : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' }
          const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/candidates/${encodeURIComponent(candidateId)}`, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Greenhouse API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { candidate: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Greenhouse request failed' } }
      },
    },
    list_applications: {
      name: 'List Applications',
      description: 'List Greenhouse applications for a candidate',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const token = String(ctx.auth.accessToken || '')
        if (!apiKey && !token) return { data: null, error: 'Greenhouse API key or OAuth token is required' }
        const candidateId = String(input.candidate_id || '')
        if (!candidateId) return { data: null, error: 'candidate_id is required' }
        try {
          const headers = token
            ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
            : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' }
          const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/candidates/${encodeURIComponent(candidateId)}/applications`, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Greenhouse API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { applications: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Greenhouse request failed' } }
      },
    },
    list_jobs: {
      name: 'List Jobs',
      description: 'List Greenhouse jobs',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const token = String(ctx.auth.accessToken || '')
        if (!apiKey && !token) return { data: null, error: 'Greenhouse API key or OAuth token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 500 })
        try {
          const headers = token
            ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
            : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' }
          const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/jobs?per_page=${perPage}`, {
            method: 'GET',
            headers,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Greenhouse API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { jobs: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Greenhouse request failed' } }
      },
    },
    add_candidate: {
      name: 'Add Candidate',
      description: 'Add a new candidate to Greenhouse. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const token = String(ctx.auth.accessToken || '')
        if (!apiKey && !token) return { data: null, error: 'Greenhouse API key or OAuth token is required' }
        const body: Record<string, unknown> = {}
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.email) body.email_addresses = [{ value: String(input.email) }]
        if (input.phone) body.phone_numbers = [{ value: String(input.phone) }]
        if (input.resume_url) body.resume_url = String(input.resume_url)
        try {
          const headers = token
            ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }
            : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' }
          const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/candidates`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Greenhouse API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { candidate: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Greenhouse request failed' } }
      },
    },
    advance_application: {
      name: 'Advance Application',
      description: 'Move an application to a new stage. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const token = String(ctx.auth.accessToken || '')
        if (!apiKey && !token) return { data: null, error: 'Greenhouse API key or OAuth token is required' }
        const applicationId = String(input.application_id || '')
        if (!applicationId) return { data: null, error: 'application_id is required' }
        const stageId = String(input.stage_id || '')
        if (!stageId) return { data: null, error: 'stage_id is required' }
        try {
          const headers = token
            ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }
            : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' }
          const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/applications/${encodeURIComponent(applicationId)}/advance`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ stage_id: Number(stageId) }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Greenhouse API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { application: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Greenhouse request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    const token = String(ctx.auth.accessToken || '')
    if (!apiKey && !token) return false
    try {
      const headers = token
        ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
        : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' }
      const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/users/me`, {
        headers,
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('greenhouse', probeError); return false }
  },
}

export default greenhouseConnector
