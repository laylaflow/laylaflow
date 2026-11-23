import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Asana connector — uses Personal Access Token (Bearer).
 * API: https://developers.asana.com/docs
 */
const asanaConnector: ConnectorDefinition = {
  key: 'asana',
  name: 'Asana',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List projects in a workspace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Asana personal access token is required' }
        const workspace = String(input.workspace_gid || (ctx.auth as Record<string, unknown>).workspace_gid || '')
        if (!workspace) return { data: null, error: 'workspace_gid is required (the Asana workspace ID)' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://app.asana.com/api/1.0/workspaces/${workspace}/projects?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).message as string : ''; if (!response.ok) return { data, error: errMsg || `Asana API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { projects: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Asana request failed' } }
      },
    },
    list_tasks: {
      name: 'List Tasks',
      description: 'List tasks in a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Asana personal access token is required' }
        const project = String(input.project_gid || '')
        if (!project) return { data: null, error: 'project_gid is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://app.asana.com/api/1.0/projects/${project}/tasks?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).message as string : ''; if (!response.ok) return { data, error: errMsg || `Asana API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { tasks: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Asana request failed' } }
      },
    },
    create_task: {
      name: 'Create Task',
      description: 'Create a task in a project. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Asana personal access token is required' }
        const workspace = String(input.workspace_gid || '')
        if (!workspace) return { data: null, error: 'workspace_gid is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name, workspace }
        if (input.assignee) body.assignee = String(input.assignee)
        if (input.due_on) body.due_on = String(input.due_on)
        if (input.notes) body.notes = String(input.notes)
        if (input.projects && Array.isArray(input.projects)) body.projects = input.projects
        try {
          const response = await fetchWithoutRedirects('https://app.asana.com/api/1.0/tasks', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ data: body }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).message as string : ''; if (!response.ok) return { data, error: errMsg || `Asana API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Asana request failed' } }
      },
    },
    complete_task: {
      name: 'Complete Task',
      description: 'Mark a task as complete. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Asana personal access token is required' }
        const taskGid = String(input.task_gid || '')
        if (!taskGid) return { data: null, error: 'task_gid is required' }
        try {
          const response = await fetchWithoutRedirects(`https://app.asana.com/api/1.0/tasks/${taskGid}`, {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ data: { completed: true } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const errors = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).message as string : ''; if (!response.ok) return { data, error: errMsg || `Asana API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: (data as Record<string, unknown>).data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Asana request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://app.asana.com/api/1.0/users/me', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('asana', probeError); return false }
  },
}

export default asanaConnector
