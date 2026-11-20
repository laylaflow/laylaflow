import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Sentry connector — uses an auth token (Bearer) issued from Sentry.
 * API: https://docs.sentry.io/api/
 */
const SENTRY_BASE = 'https://sentry.io/api/0'

const sentryConnector: ConnectorDefinition = {
  key: 'sentry',
  name: 'Sentry',
  operations: {
    list_organizations: {
      name: 'List Organizations',
      description: 'List Sentry organizations accessible to the token',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Sentry auth token is required' }
        try {
          const response = await fetchWithoutRedirects(`${SENTRY_BASE}/organizations/`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.detail === 'string' ? String((data as Record<string, unknown>).detail) : `Sentry API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { organizations: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Sentry request failed' } }
      },
    },
    list_projects: {
      name: 'List Projects',
      description: 'List Sentry projects for an organization',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Sentry auth token is required' }
        const org = String(input.organization_slug || '')
        if (!org) return { data: null, error: 'organization_slug is required' }
        try {
          const response = await fetchWithoutRedirects(`${SENTRY_BASE}/organizations/${encodeURIComponent(org)}/projects/`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Sentry API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { projects: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Sentry request failed' } }
      },
    },
    list_issues: {
      name: 'List Issues',
      description: 'List Sentry issues for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Sentry auth token is required' }
        const org = String(input.organization_slug || '')
        if (!org) return { data: null, error: 'organization_slug is required' }
        try {
          const query = new URLSearchParams()
          if (input.project_id) query.set('statsPeriod', '24h')
          if (input.query) query.set('query', String(input.query))
          if (input.sort) query.set('sort', String(input.sort))
          query.set('query', query.get('query') || 'is:unresolved')
          const qs = query.toString() ? `?${query.toString()}` : ''
          const response = await fetchWithoutRedirects(`${SENTRY_BASE}/organizations/${encodeURIComponent(org)}/issues/${qs}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Sentry API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { issues: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Sentry request failed' } }
      },
    },
    get_issue: {
      name: 'Get Issue',
      description: 'Get a Sentry issue by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Sentry auth token is required' }
        const issueId = String(input.issue_id || '')
        if (!issueId) return { data: null, error: 'issue_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${SENTRY_BASE}/issues/${encodeURIComponent(issueId)}/`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Sentry API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { issue: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Sentry request failed' } }
      },
    },
    resolve_issue: {
      name: 'Resolve Issue',
      description: 'Mark a Sentry issue as resolved. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Sentry auth token is required' }
        const issueId = String(input.issue_id || '')
        if (!issueId) return { data: null, error: 'issue_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${SENTRY_BASE}/issues/${encodeURIComponent(issueId)}/`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ status: 'resolved' }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Sentry API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { issue: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Sentry request failed' } }
      },
    },
    create_release: {
      name: 'Create Release',
      description: 'Create a Sentry release. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Sentry auth token is required' }
        const org = String(input.organization_slug || '')
        if (!org) return { data: null, error: 'organization_slug is required' }
        const version = String(input.version || '')
        if (!version) return { data: null, error: 'version is required' }
        const body: Record<string, unknown> = { version }
        if (input.projects && Array.isArray(input.projects)) body.projects = input.projects
        if (input.url) body.url = String(input.url)
        try {
          const response = await fetchWithoutRedirects(`${SENTRY_BASE}/organizations/${encodeURIComponent(org)}/releases/`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Sentry API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { release: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Sentry request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${SENTRY_BASE}/organizations/`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('sentry', probeError); return false }
  },
}

export default sentryConnector
