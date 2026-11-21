import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Split Admin API connector.
 * Admin API keys use Authorization: Bearer. All Admin API v2 paths are
 * prefixed with /internal/api/v2.
 */
const SPLIT_BASE = 'https://api.split.io/internal/api/v2'

function splitToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function splitHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function splitError(data: unknown, status: number): string {
  const root = data && typeof data === 'object' ? data as Record<string, unknown> : null
  if (!root) return `Split API error ${status}`
  const errors = root.errors
  if (Array.isArray(errors) && errors.length > 0 && errors[0] && typeof errors[0] === 'object') {
    const message = (errors[0] as Record<string, unknown>).message
    if (typeof message === 'string' && message) return message
  }
  return typeof root.message === 'string' && root.message ? root.message : `Split API error ${status}`
}

function splitWorkspaceId(ctx: ConnectorContext, input: Record<string, unknown>): string {
  return String(input.workspace_id || ctx.auth.workspace_id || '').trim()
}

function splitOffset(value: unknown): number {
  const offset = Number(value ?? 0)
  return Number.isInteger(offset) && offset >= 0 ? offset : 0
}

async function splitRequest(
  ctx: ConnectorContext,
  token: string,
  url: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: unknown }> {
  const response = await fetchWithoutRedirects(url, {
    ...init,
    headers: { ...splitHeaders(token, Boolean(init.body)), ...(init.headers as Record<string, string> | undefined) },
    signal: init.signal || ctx.signal || AbortSignal.timeout(30_000),
  })
  const data = await readBoundedJson(response)
  return { response, data }
}

function splitFailure(response: Response, data: unknown): ConnectorResponse {
  return {
    data,
    error: splitError(data, response.status),
    ...providerStatusFields(response.status, response.headers.get('retry-after')),
  }
}

const splitConnector: ConnectorDefinition = {
  key: 'split',
  name: 'Split',
  operations: {
    list_environments: {
      name: 'List Environments',
      description: 'List Split environments for a workspace',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        try {
          const { response, data } = await splitRequest(ctx, token, `${SPLIT_BASE}/environments/ws/${encodeURIComponent(workspaceId)}`)
          if (!response.ok) return splitFailure(response, data)
          const root = data && typeof data === 'object' ? data as Record<string, unknown> : {}
          return { data: { environments: root.objects || root.environments || data || [] } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
    list_splits: {
      name: 'List Splits',
      description: 'List feature flags in a Split workspace',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        const limit = clampPageSize(input.limit, { fallback: 20, max: 50 })
        const params = new URLSearchParams({ limit: String(limit), offset: String(splitOffset(input.offset)) })
        try {
          const { response, data } = await splitRequest(ctx, token, `${SPLIT_BASE}/splits/ws/${encodeURIComponent(workspaceId)}/?${params.toString()}`)
          if (!response.ok) return splitFailure(response, data)
          const root = data && typeof data === 'object' ? data as Record<string, unknown> : {}
          return { data: { splits: root.objects || [], offset: root.offset ?? 0, limit: root.limit ?? limit, totalCount: root.totalCount ?? null } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
    get_split: {
      name: 'Get Split',
      description: 'Get a feature flag definition by name in a workspace',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        const name = String(input.name || input.split_name || '').trim()
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        if (!name) return { data: null, error: 'name (feature flag name) is required' }
        try {
          const { response, data } = await splitRequest(ctx, token, `${SPLIT_BASE}/splits/ws/${encodeURIComponent(workspaceId)}/${encodeURIComponent(name)}`)
          if (!response.ok) return splitFailure(response, data)
          return { data: { split: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
    create_split: {
      name: 'Create Split',
      description: 'Create a feature flag for a traffic type. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        const name = String(input.name || '').trim()
        const trafficType = String(input.traffic_type_id || input.traffic_type || '').trim()
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        if (!name) return { data: null, error: 'name is required' }
        if (!trafficType) return { data: null, error: 'traffic_type_id or traffic_type is required' }
        const body: Record<string, unknown> = { name }
        if (typeof input.description === 'string') body.description = input.description
        if (Array.isArray(input.owners)) body.owners = input.owners
        try {
          const { response, data } = await splitRequest(
            ctx,
            token,
            `${SPLIT_BASE}/splits/ws/${encodeURIComponent(workspaceId)}/trafficTypes/${encodeURIComponent(trafficType)}`,
            { method: 'POST', body: JSON.stringify(body) },
          )
          if (!response.ok) return splitFailure(response, data)
          return { data: { split: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
    update_split: {
      name: 'Update Split Description',
      description: 'Update a feature flag description using a JSON Patch. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        const name = String(input.name || input.split_name || '').trim()
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        if (!name) return { data: null, error: 'name (feature flag name) is required' }
        if (typeof input.description !== 'string' || !input.description.trim()) {
          return { data: null, error: 'description is required; Split does not support renaming a flag through this operation' }
        }
        const patch = [{ op: 'replace', path: '/description', value: input.description }]
        try {
          const { response, data } = await splitRequest(
            ctx,
            token,
            `${SPLIT_BASE}/splits/ws/${encodeURIComponent(workspaceId)}/${encodeURIComponent(name)}`,
            { method: 'PATCH', body: JSON.stringify(patch) },
          )
          if (!response.ok) return splitFailure(response, data)
          return { data: { split: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
    kill_split: {
      name: 'Kill Split in Environment',
      description: 'Kill a feature flag in one environment. Writes data — put a Human Approval step before this.',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        const name = String(input.name || input.split_name || '').trim()
        const environment = String(input.environment_id || input.environment_name || '').trim()
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        if (!name) return { data: null, error: 'name (feature flag name) is required' }
        if (!environment) return { data: null, error: 'environment_id or environment_name is required' }
        const body: Record<string, unknown> = {}
        if (typeof input.comment === 'string' && input.comment.trim()) body.comment = input.comment.trim()
        try {
          const { response, data } = await splitRequest(
            ctx,
            token,
            `${SPLIT_BASE}/splits/ws/${encodeURIComponent(workspaceId)}/${encodeURIComponent(name)}/environments/${encodeURIComponent(environment)}/kill`,
            { method: 'PUT', body: JSON.stringify(body) },
          )
          if (!response.ok) return splitFailure(response, data)
          return { data: { killed: true, split: name, environment, result: data } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
    list_traffic_types: {
      name: 'List Traffic Types',
      description: 'List traffic types in a Split workspace',
      async execute(ctx, input) {
        const token = splitToken(ctx)
        if (!token) return { data: null, error: 'Split Admin API key is required' }
        const workspaceId = splitWorkspaceId(ctx, input)
        if (!workspaceId) return { data: null, error: 'workspace_id is required (credential field or input)' }
        try {
          const { response, data } = await splitRequest(ctx, token, `${SPLIT_BASE}/trafficTypes/ws/${encodeURIComponent(workspaceId)}`)
          if (!response.ok) return splitFailure(response, data)
          const root = data && typeof data === 'object' ? data as Record<string, unknown> : {}
          return { data: { traffic_types: root.objects || root.trafficTypes || data || [] } }
        } catch (error) {
          return { data: null, error: error instanceof Error ? error.message : 'Split request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = splitToken(ctx)
    if (!token) return false
    try {
      const workspaceId = String(ctx.auth.workspace_id || '').trim()
      const url = workspaceId
        ? `${SPLIT_BASE}/environments/ws/${encodeURIComponent(workspaceId)}`
        : `${SPLIT_BASE}/workspaces?limit=1`
      const { response } = await splitRequest(ctx, token, url)
      return response.ok
    } catch (probeError) {
      recordProbeFailure('split', probeError)
      return false
    }
  },
}

export default splitConnector
