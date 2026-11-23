import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * GitLab connector — uses a personal access token (Bearer) or OAuth2 token.
 * The user can supply a custom GitLab base URL on the credential's `site`
 * field (for self-hosted GitLab). Default: https://gitlab.com/api/v4.
 * API: https://docs.gitlab.com/ee/api/
 */
function gitlabBase(ctx: ConnectorContext): string {
  const site = String((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).url || '')
  if (!site) return 'https://gitlab.com/api/v4'
  const normalized = site.replace(/\/+$/, '').replace('/api/v4$', '')
  // If the user pasted just a host URL (no /api/v4), append it; otherwise use as-is.
  return /\/api\/v\d+$/.test(normalized) ? normalized : `${normalized}/api/v4`
}

const gitlabConnector: ConnectorDefinition = {
  key: 'gitlab',
  name: 'GitLab',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List GitLab projects the credential can see',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const membership = String(input.membership || 'true')
        const url = `${gitlabBase(ctx)}/projects?per_page=${perPage}&page=1&membership=${encodeURIComponent(membership)}&order_by=last_activity_at`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { projects: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    list_issues: {
      name: 'List Issues',
      description: 'List GitLab issues for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required (numeric id or url-encoded path)' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const url = `${gitlabBase(ctx)}/projects/${encodeURIComponent(projectId)}/issues?per_page=${perPage}&page=1&state=opened&order_by=created_at&sort=desc`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { issues: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    create_issue: {
      name: 'Create Issue',
      description: 'Create a GitLab issue. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const title = String(input.title || '')
        if (!title) return { data: null, error: 'title is required' }
        const body: Record<string, unknown> = { title }
        if (input.description) body.description = String(input.description)
        if (input.labels && Array.isArray(input.labels)) body.labels = (input.labels as unknown[]).filter((l): l is string => typeof l === 'string').join(',')
        if (input.assignee_ids && Array.isArray(input.assignee_ids)) body.assignee_ids = input.assignee_ids
        if (input.milestone_id) body.milestone_id = Number(input.milestone_id)
        try {
          const response = await fetchWithoutRedirects(`${gitlabBase(ctx)}/projects/${encodeURIComponent(projectId)}/issues`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { issue: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    list_merge_requests: {
      name: 'List Merge Requests',
      description: 'List GitLab merge requests for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const state = String(input.state || 'opened')
        const url = `${gitlabBase(ctx)}/projects/${encodeURIComponent(projectId)}/merge_requests?per_page=${perPage}&page=1&state=${encodeURIComponent(state)}&order_by=created_at&sort=desc`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { mergeRequests: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    create_merge_request: {
      name: 'Create Merge Request',
      description: 'Create a GitLab merge request. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const sourceBranch = String(input.source_branch || '')
        if (!sourceBranch) return { data: null, error: 'source_branch is required' }
        const targetBranch = String(input.target_branch || '')
        if (!targetBranch) return { data: null, error: 'target_branch is required' }
        const title = String(input.title || '')
        if (!title) return { data: null, error: 'title is required' }
        const body: Record<string, unknown> = { source_branch: sourceBranch, target_branch: targetBranch, title }
        if (input.description) body.description = String(input.description)
        if (input.assignee_id) body.assignee_id = Number(input.assignee_id)
        if (input.target_project_id) body.target_project_id = Number(input.target_project_id)
        try {
          const response = await fetchWithoutRedirects(`${gitlabBase(ctx)}/projects/${encodeURIComponent(projectId)}/merge_requests`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { mergeRequest: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    list_pipelines: {
      name: 'List Pipelines',
      description: 'List GitLab CI pipelines for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const url = `${gitlabBase(ctx)}/projects/${encodeURIComponent(projectId)}/pipelines?per_page=${perPage}&page=1&order_by=id&sort=desc`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { pipelines: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    list_groups: {
      name: 'List Groups',
      description: 'List GitLab groups the credential can see',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 50), { fallback: 50, max: 100 })
        const url = `${gitlabBase(ctx)}/groups?per_page=${perPage}&page=1&order_by=last_activity_at&sort=desc`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { groups: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
    get_current_user: {
      name: 'Get Current User',
      description: 'Get the authenticated GitLab user',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'GitLab access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${gitlabBase(ctx)}/user`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errObj = (data as Record<string, unknown>)?.message as string | string[] | undefined
            const errMsg = typeof errObj === 'string' ? errObj : (Array.isArray(errObj) ? errObj[0] : `GitLab API error ${response.status}`)
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { user: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'GitLab request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${gitlabBase(ctx)}/user`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('gitlab', probeError); return false }
  },
}

export default gitlabConnector
