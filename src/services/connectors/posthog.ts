import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * PostHog connector — product analytics. The Personal API Key is sent in the
 * Authorization Bearer header; the numeric project id (from the PostHog
 * project settings URL) is read from the credential's project_id field with
 * a per-operation input fallback. Base URL is selected from the US or EU
 * PostHog region configured on the credential.
 * API: https://posthog.com/docs/api
 */
const POSTHOG_BASE = 'https://us.posthog.com'

function posthogBase(ctx: ConnectorContext): string {
  const host = String(ctx.auth.host || POSTHOG_BASE).replace(/\/+$/, '')
  return host === 'https://eu.posthog.com' ? host : POSTHOG_BASE
}

function posthogIngestionBase(ctx: ConnectorContext): string {
  return posthogBase(ctx) === 'https://eu.posthog.com'
    ? 'https://eu.i.posthog.com'
    : 'https://us.i.posthog.com'
}

function posthogToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function posthogProjectId(ctx: ConnectorContext, input: Record<string, unknown>): string {
  return String(input.project_id || (ctx.auth as Record<string, unknown>).project_id || '')
}

function posthogError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  const detail = root?.detail
  if (typeof detail === 'string' && detail) return detail
  const message = root?.message
  if (typeof message === 'string' && message) return message
  return `PostHog API error ${status}`
}

function posthogHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function posthogProjectUrl(ctx: ConnectorContext, input: Record<string, unknown>, path: string): string {
  const projectId = posthogProjectId(ctx, input)
  if (!projectId) throw new Error('PostHog project_id is required')
  return `${posthogBase(ctx)}/api/projects/${encodeURIComponent(projectId)}${path}`
}

const posthogConnector: ConnectorDefinition = {
  key: 'posthog',
  name: 'PostHog',
  operations: {
    capture_event: {
      name: 'Capture Event',
      description: 'Send an event to PostHog. Requires a project token; the personal API key is used only for management APIs.',
      async execute(ctx, input) {
        const projectToken = String(input.project_token || ctx.auth.project_token || ctx.auth.projectToken || '')
        const event = String(input.event || '').trim()
        const distinctId = String(input.distinct_id || '').trim()
        if (!projectToken) return { data: null, error: 'PostHog project_token is required for event ingestion' }
        if (!event || !distinctId) return { data: null, error: 'event and distinct_id are required' }
        if (input.properties !== undefined && (!input.properties || typeof input.properties !== 'object' || Array.isArray(input.properties))) {
          return { data: null, error: 'properties must be a JSON object when provided' }
        }
        const properties = input.properties || {}
        try {
          const response = await fetchWithoutRedirects(`${posthogIngestionBase(ctx)}/i/v0/e/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ api_key: projectToken, event, distinct_id: distinctId, properties }),
            signal: ctx.signal ?? AbortSignal.timeout(30_000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `PostHog capture failed (${response.status})`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: data ?? { status: 'captured', event, distinct_id: distinctId } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'PostHog capture failed' }
        }
      },
    },
    run_query: {
      name: 'Run HogQL Query',
      description: 'Run a read-only HogQL query against a PostHog project.',
      async execute(ctx, input) {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const query = String(input.query || '').trim()
        if (!query) return { data: null, error: 'query is required' }
        try {
          const response = await fetchWithoutRedirects(posthogProjectUrl(ctx, input, '/query/'), {
            method: 'POST',
            headers: posthogHeaders(token, true),
            body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
            signal: ctx.signal ?? AbortSignal.timeout(30_000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'PostHog query failed' }
        }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List raw events captured for the project (most recent first)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const projectId = posthogProjectId(ctx, input)
        if (!projectId) return { data: null, error: 'project_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.event) params.set('event', String(input.event))
        if (input.person_id) params.set('person_id', String(input.person_id))
        if (input.distinct_id) params.set('distinct_id', String(input.distinct_id))
        if (input.after) params.set('after', String(input.after))
        if (input.before) params.set('before', String(input.before))
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${posthogProjectUrl(ctx, input, '/events/')}?${params.toString()}`, {
            method: 'GET',
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { events: root.results || [], nextCursor: root.next || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog events request failed' }
        }
      },
    },
    list_persons: {
      name: 'List Persons',
      description: 'List persons (identified users) in the project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const projectId = posthogProjectId(ctx, input)
        if (!projectId) return { data: null, error: 'project_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        if (input.email) params.set('email', String(input.email))
        if (input.search) params.set('search', String(input.search))
        if (input.distinct_id) params.set('distinct_id', String(input.distinct_id))
        try {
          const response = await fetchWithoutRedirects(`${posthogProjectUrl(ctx, input, '/persons/')}?${params.toString()}`, {
            method: 'GET',
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { persons: root.results || [], nextCursor: root.next || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog persons request failed' }
        }
      },
    },
    get_person: {
      name: 'Get Person',
      description: 'Get a person by PostHog person id or distinct_id.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const personId = String(input.person_id || input.id || '').trim()
        const distinctId = String(input.distinct_id || '').trim()
        if (!personId && !distinctId) return { data: null, error: 'person_id or distinct_id is required' }
        try {
          const url = personId
            ? posthogProjectUrl(ctx, input, `/persons/${encodeURIComponent(personId)}/`)
            : `${posthogProjectUrl(ctx, input, '/persons/')}?${new URLSearchParams({ distinct_id: distinctId }).toString()}`
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { person: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog person request failed' }
        }
      },
    },
    list_feature_flags: {
      name: 'List Feature Flags',
      description: 'List feature flags in the project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const projectId = posthogProjectId(ctx, input)
        if (!projectId) return { data: null, error: 'project_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${posthogProjectUrl(ctx, input, '/feature_flags/')}?${params.toString()}`, {
            method: 'GET',
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { feature_flags: root.results || [], nextCursor: root.next || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog feature flags request failed' }
        }
      },
    },
    create_feature_flag: {
      name: 'Create Feature Flag',
      description: 'Create a feature flag in the project. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const projectId = posthogProjectId(ctx, input)
        if (!projectId) return { data: null, error: 'project_id is required (credential field or input)' }
        const key = String(input.key || '')
        if (!key) return { data: null, error: 'key (feature flag key) is required' }
        const rollout = input.rollout_percentage === undefined ? 100 : Number(input.rollout_percentage)
        if (!Number.isFinite(rollout) || rollout < 0 || rollout > 100) {
          return { data: null, error: 'rollout_percentage must be a number between 0 and 100' }
        }
        if (input.filters !== undefined && (!input.filters || typeof input.filters !== 'object' || Array.isArray(input.filters))) {
          return { data: null, error: 'filters must be a JSON object when provided' }
        }
        const filters = input.filters && typeof input.filters === 'object' && !Array.isArray(input.filters)
          ? input.filters
          : { groups: [{ properties: [], rollout_percentage: rollout }] }
        const body: Record<string, unknown> = {
          key,
          name: String(input.name || key),
          active: input.active !== false,
          filters,
        }
        if (input.description) body.description = String(input.description)
        if (Array.isArray(input.conditions)) body.conditions = input.conditions
        if (input.aggregation_group_type_usage) body.aggregation_group_type_usage = input.aggregation_group_type_usage
        try {
          const response = await fetchWithoutRedirects(posthogProjectUrl(ctx, input, '/feature_flags/'), {
            method: 'POST',
            headers: posthogHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { feature_flag: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog create feature flag failed' }
        }
      },
    },
    list_cohorts: {
      name: 'List Cohorts',
      description: 'List cohorts (static and dynamic) in the project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const projectId = posthogProjectId(ctx, input)
        if (!projectId) return { data: null, error: 'project_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${posthogProjectUrl(ctx, input, '/cohorts/')}?${params.toString()}`, {
            method: 'GET',
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { cohorts: root.results || [], nextCursor: root.next || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog cohorts request failed' }
        }
      },
    },
    list_insights: {
      name: 'List Insights',
      description: 'List saved insights in the project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const projectId = posthogProjectId(ctx, input)
        if (!projectId) return { data: null, error: 'project_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        if (input.search) params.set('search', String(input.search))
        try {
          const response = await fetchWithoutRedirects(`${posthogProjectUrl(ctx, input, '/insights/')}?${params.toString()}`, {
            method: 'GET',
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { insights: root.results || [], nextCursor: root.next || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'PostHog insights request failed' }
        }
      },
    },
    get_insight: {
      name: 'Get Insight',
      description: 'Retrieve a saved PostHog insight by id.',
      async execute(ctx, input) {
        const token = posthogToken(ctx)
        if (!token) return { data: null, error: 'PostHog personal API key is required' }
        const id = String(input.insight_id || input.id || '').trim()
        if (!id) return { data: null, error: 'insight_id is required' }
        try {
          const response = await fetchWithoutRedirects(posthogProjectUrl(ctx, input, `/insights/${encodeURIComponent(id)}/`), {
            headers: posthogHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30_000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: posthogError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { insight: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'PostHog request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = posthogToken(ctx)
    if (!token) return false
    try {
      // /api/users/@me/ resolves the personal key identity without a project id.
      const response = await fetchWithoutRedirects(`${posthogBase(ctx)}/api/users/@me/`, {
        headers: posthogHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('posthog', probeError)
      return false
    }
  },
}

export default posthogConnector
