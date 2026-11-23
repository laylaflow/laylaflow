import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Vercel connector — uses an access token (Bearer).
 * API: https://vercel.com/docs/rest-api
 */
const VERCEL_BASE = 'https://api.vercel.com'

const vercelConnector: ConnectorDefinition = {
  key: 'vercel',
  name: 'Vercel',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List Vercel projects',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (typeof input.teamId === 'string' && input.teamId.trim()) params.set('teamId', input.teamId.trim())
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v9/projects?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { projects: (data as Record<string, unknown>).projects || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    get_project: {
      name: 'Get Project',
      description: 'Get a Vercel project by ID or name',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const projectId = String(input.project_id || input.project_name || '')
        if (!projectId) return { data: null, error: 'project_id or project_name is required' }
        const params = new URLSearchParams()
        if (typeof input.teamId === 'string' && input.teamId.trim()) params.set('teamId', input.teamId.trim())
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v9/projects/${encodeURIComponent(projectId)}${qs}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { project: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    list_deployments: {
      name: 'List Deployments',
      description: 'List Vercel deployments for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const projectId = String(input.project_id || input.project_name || '')
        if (!projectId) return { data: null, error: 'project_id or project_name is required' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        params.set('projectIdOrName', projectId)
        if (typeof input.teamId === 'string' && input.teamId.trim()) params.set('teamId', input.teamId.trim())
        if (typeof input.state === 'string' && input.state.trim()) params.set('state', input.state.trim())
        if (typeof input.target === 'string' && input.target.trim()) params.set('target', input.target.trim())
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v6/deployments?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deployments: (data as Record<string, unknown>).deployments || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    get_deployment: {
      name: 'Get Deployment',
      description: 'Get a Vercel deployment by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const deploymentId = String(input.deployment_id || '')
        if (!deploymentId) return { data: null, error: 'deployment_id is required' }
        const params = new URLSearchParams()
        if (typeof input.teamId === 'string' && input.teamId.trim()) params.set('teamId', input.teamId.trim())
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v13/deployments/${encodeURIComponent(deploymentId)}${qs}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deployment: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    create_deployment: {
      name: 'Create Deployment',
      description: 'Create a Vercel deployment for a project. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const projectId = String(input.project_id || input.project_name || '')
        if (!projectId) return { data: null, error: 'project_id or project_name is required' }
        const files = input.files
        if (!Array.isArray(files) || files.length === 0) return { data: null, error: 'files array is required (gitSource or file manifest)' }
        const body: Record<string, unknown> = { name: projectId, files }
        if (input.target) body.target = String(input.target)
        if (input.gitSource && typeof input.gitSource === 'object') body.gitSource = input.gitSource
        const params = new URLSearchParams()
        if (typeof input.teamId === 'string' && input.teamId.trim()) params.set('teamId', input.teamId.trim())
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v13/deployments${qs}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deploymentId: (data as Record<string, unknown>).id, deployment: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    cancel_deployment: {
      name: 'Cancel Deployment',
      description: 'Cancel an in-progress Vercel deployment. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const deploymentId = String(input.deployment_id || '')
        if (!deploymentId) return { data: null, error: 'deployment_id is required' }
        const params = new URLSearchParams()
        if (typeof input.teamId === 'string' && input.teamId.trim()) params.set('teamId', input.teamId.trim())
        const qs = params.toString() ? `?${params.toString()}` : ''
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v13/deployments/${encodeURIComponent(deploymentId)}/cancel${qs}`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deployment: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    list_users: {
      name: 'List Team Members',
      description: 'List Vercel team members for the current team',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        const teamId = String(input.teamId || '')
        if (!teamId) return { data: null, error: 'teamId is required' }
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v2/teams/${encodeURIComponent(teamId)}/members`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { users: (data as Record<string, unknown>).members || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
    get_user: {
      name: 'Get Current User',
      description: 'Get the authenticated Vercel user',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Vercel access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v2/user`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.error as Record<string, unknown> | undefined
            const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Vercel API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { user: (data as Record<string, unknown>).user } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Vercel request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${VERCEL_BASE}/v2/user`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('vercel', probeError); return false }
  },
}

export default vercelConnector
