import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Split connector — feature flag platform. The API key is sent in the
 * Authorization Bearer header.
 * API: https://docs.split.io/reference
 */
const SPLIT_BASE = 'https://api.split.io'

function splitToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function splitHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function splitError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  if (!root) return `Split API error ${status}`
  // Split's REST API wraps errors as { errors: [{ message, code, ... }] }.
  const errors = root.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const first = (errors[0] as Record<string, unknown>).message
    if (typeof first === 'string' && first) return first
  }
  const message = root.message
  if (typeof message === 'string' && message) return message
  return `Split API error ${status}`
}

const splitConnector: ConnectorDefinition = {
  key: 'split',
  name: 'Split',
  operations: {
    list_environments: {
      name: 'List Environments',
      description: 'List Split environments for the workspace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/environments?workspaceId=${encodeURIComponent(workspaceId)}`, {
            method: 'GET',
            headers: splitHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { environments: root.objects || root.environments || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
    list_splits: {
      name: 'List Splits',
      description: 'List feature flag splits in a workspace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 20, max: 100 })
        const params = new URLSearchParams({ workspaceId, limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/splits?${params.toString()}`, {
            method: 'GET',
            headers: splitHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { splits: root.objects || root.splits || [], meta: root.pagination || {} } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
    get_split: {
      name: 'Get Split',
      description: 'Get a Split feature flag by name (in a workspace)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        const name = String(input.name || input.split_name || '')
        if (!name) return { data: null, error: 'name (split name) is required' }
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/splits/${encodeURIComponent(name)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
            method: 'GET',
            headers: splitHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { split: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
    create_split: {
      name: 'Create Split',
      description: 'Create a new feature flag split. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name (split name) is required' }
        const trafficTypeId = String(input.traffic_type_id || input.traffic_type || '')
        if (!trafficTypeId) return { data: null, error: 'traffic_type_id is required' }
        const body: Record<string, unknown> = { name, trafficTypeId }
        if (input.description) body.description = String(input.description)
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/splits?workspaceId=${encodeURIComponent(workspaceId)}`, {
            method: 'POST',
            headers: splitHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { split: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
    update_split: {
      name: 'Update Split',
      description: 'Update a Split feature flag (e.g. rename or change the description). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        const name = String(input.name || input.split_name || '')
        if (!name) return { data: null, error: 'name (split name) is required' }
        const body: Record<string, unknown> = {}
        if (input.new_name) body.name = String(input.new_name)
        if (input.description !== undefined) body.description = String(input.description)
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (new_name, description)' }
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/splits/${encodeURIComponent(name)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
            method: 'PUT',
            headers: splitHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { split: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
    kill_split: {
      name: 'Kill Split',
      description: 'Kill a Split feature flag (turn it off in every environment). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        const name = String(input.name || input.split_name || '')
        if (!name) return { data: null, error: 'name (split name) is required' }
        const params = new URLSearchParams({ workspaceId })
        if (input.environment_id || input.environment_name) {
          params.set('environmentId', String(input.environment_id || input.environment_name))
        }
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/splits/${encodeURIComponent(name)}/kill?${params.toString()}`, {
            method: 'POST',
            headers: splitHeaders(token, true),
            body: JSON.stringify({}),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { killed: true, split: name } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
    list_traffic_types: {
      name: 'List Traffic Types',
      description: 'List traffic types in the workspace (used to scope new splits)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split API key is required' }
        const workspaceId = String(input.workspace_id || (ctx.auth as Record<string, unknown>).workspace_id || '')
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        try {
          const response = await fetchWithoutRedirects(`${SPLIT_BASE}/v2/traffic-types?workspaceId=${encodeURIComponent(workspaceId)}`, {
            method: 'GET',
            headers: splitHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: splitError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { traffic_types: root.objects || root.trafficTypes || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Split request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = splitToken(ctx)
    if (!token) return false
    try {
      // /v2/traffic-types is a small read-only surface that verifies the API key.
      const workspaceId = String((ctx.auth as Record<string, unknown>).workspace_id || '')
      const url = workspaceId
        ? `${SPLIT_BASE}/v2/traffic-types?workspaceId=${encodeURIComponent(workspaceId)}`
        : `${SPLIT_BASE}/v2/environments`
      const response = await fetchWithoutRedirects(url, {
        headers: splitHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('split', probeError)
      return false
    }
  },
}

export default splitConnector
