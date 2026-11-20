import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * PostHog connector — product analytics. Personal API key (Bearer) is stored
 * in api_key; the project id (numeric, from the PostHog project settings URL)
 * is read from the credential's project_id field or the operation input.
 * API: https://posthog.com/docs/api
 */
function projectApi(ctx: ConnectorContext, input: Record<string, unknown>, path: string): string {
  const projectId = String(input.project_id || (ctx.auth as Record<string, unknown>).project_id || '')
  if (!projectId) return ''
  const host = String((ctx.auth as Record<string, unknown>).host || 'https://us.posthog.com').replace(/\/$/, '')
  // Enforce a fixed host allowlist: the credential host is operator-controlled
  // but a malformed one must never point the connector at an arbitrary origin.
  const base = /^https:\/\/(us|eu)\.posthog\.com$/.test(host) ? host : 'https://us.posthog.com'
  return `${base}/api/projects/${encodeURIComponent(projectId)}${path}`
}

function posthogError(data: unknown, status: number): string {
  const detail = (data as Record<string, unknown> | null)?.detail
  return (typeof detail === 'string' && detail) || `PostHog API error ${status}`
}

const posthogConnector: ConnectorDefinition = {
  key: 'posthog',
  name: 'PostHog',
  operations: {
    capture_event: {
      name: 'Capture Event',
      description: 'Capture a product analytics event for a user. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const url = projectApi(ctx, input, '/capture/')
        if (!url) return { data: null, error: 'project_id is required (credential field or input)' }
        const event = String(input.event || '')
        if (!event) return { data: null, error: 'event (event name) is required' }
        const distinctId = String(input.distinct_id || '')
        if (!distinctId) return { data: null, error: 'distinct_id (the user or device identifier) is required' }
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ event, distinct_id: distinctId, properties: (input.properties && typeof input.properties === 'object') ? input.properties : {}, timestamp: input.timestamp || undefined }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { captured: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PostHog capture failed' } }
      },
    },
    run_query: {
      name: 'Run Query',
      description: 'Run a HogQL query against the project and return the result rows',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const url = projectApi(ctx, input, '/query/')
        if (!url) return { data: null, error: 'project_id is required (credential field or input)' }
        const query = String(input.query || '')
        if (!query) return { data: null, error: 'query (HogQL, e.g. SELECT count() FROM events) is required' }
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const result = data as Record<string, unknown>
          return { data: { columns: result.columns ?? [], rows: result.results ?? [], types: result.types ?? [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PostHog query failed' } }
      },
    },
    list_insights: {
      name: 'List Insights',
      description: 'List saved insights in the project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const url = projectApi(ctx, input, `/insights/?limit=${clampPageSize(input.limit, { fallback: 20, max: 100 })}`)
        if (!url) return { data: null, error: 'project_id is required (credential field or input)' }
        try {
          const response = await fetchWithoutRedirects(url, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { insights: (data as Record<string, unknown>).results ?? [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PostHog insights request failed' } }
      },
    },
    get_insight: {
      name: 'Get Insight',
      description: 'Get a saved insight by id, including its latest result',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const insightId = String(input.insight_id || '')
        if (!insightId) return { data: null, error: 'insight_id is required' }
        const url = projectApi(ctx, input, `/insights/${encodeURIComponent(insightId)}/`)
        if (!url) return { data: null, error: 'project_id is required (credential field or input)' }
        try {
          const response = await fetchWithoutRedirects(url, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { insight: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'PostHog insight request failed' } }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      // /api/users/@me/ resolves the personal key identity without a project id.
      const response = await fetchWithoutRedirects('https://us.posthog.com/api/users/@me/', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('posthog', probeError); return false }
  },
}

export default posthogConnector
