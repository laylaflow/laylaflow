import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Lever ATS connector — uses OAuth2 (Bearer).
 * API: https://developer.lever.co/reference
 */
const LEVER_BASE = 'https://api.lever.co/v1'

const leverConnector: ConnectorDefinition = {
  key: 'lever',
  name: 'Lever',
  operations: {
    list_candidates: {
      name: 'List Candidates',
      description: 'List Lever candidates',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Lever OAuth access token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${LEVER_BASE}/candidates?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Lever API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { candidates: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Lever request failed' } }
      },
    },
    get_candidate: {
      name: 'Get Candidate',
      description: 'Get a Lever candidate by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Lever OAuth access token is required' }
        const candidateId = String(input.candidate_id || '')
        if (!candidateId) return { data: null, error: 'candidate_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${LEVER_BASE}/candidates/${encodeURIComponent(candidateId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Lever API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { candidate: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Lever request failed' } }
      },
    },
    list_postings: {
      name: 'List Postings',
      description: 'List Lever job postings',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Lever OAuth access token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${LEVER_BASE}/postings?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Lever API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { postings: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Lever request failed' } }
      },
    },
    create_candidate: {
      name: 'Create Candidate',
      description: 'Create a Lever candidate. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Lever OAuth access token is required' }
        const body: Record<string, unknown> = {}
        if (input.name) body.name = String(input.name)
        if (input.emails && Array.isArray(input.emails)) body.emails = input.emails
        if (input.phones && Array.isArray(input.phones)) body.phones = input.phones
        if (input.links && Array.isArray(input.links)) body.links = input.links
        if (input.tags && Array.isArray(input.tags)) body.tags = input.tags
        try {
          const response = await fetchWithoutRedirects(`${LEVER_BASE}/candidates`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Lever API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { candidate: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Lever request failed' } }
      },
    },
    list_applications: {
      name: 'List Applications',
      description: 'List applications for a Lever candidate',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Lever OAuth access token is required' }
        const candidateId = String(input.candidate_id || '')
        if (!candidateId) return { data: null, error: 'candidate_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${LEVER_BASE}/candidates/${encodeURIComponent(candidateId)}/applications`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Lever API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { applications: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Lever request failed' } }
      },
    },
    add_candidate_note: {
      name: 'Add Note to Candidate',
      description: 'Add a note to a Lever candidate. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Lever OAuth access token is required' }
        const candidateId = String(input.candidate_id || '')
        if (!candidateId) return { data: null, error: 'candidate_id is required' }
        const note = String(input.note || '')
        if (!note) return { data: null, error: 'note is required' }
        try {
          const response = await fetchWithoutRedirects(`${LEVER_BASE}/candidates/${encodeURIComponent(candidateId)}/notes`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ text: note }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Lever API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { note: (data as Record<string, unknown>).data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Lever request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${LEVER_BASE}/user`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('lever', probeError); return false }
  },
}

export default leverConnector
