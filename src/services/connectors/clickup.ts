import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * ClickUp connector — uses Personal API Token (Authorization header).
 * API: https://developer.clickup.com/
 */
const clickupConnector: ConnectorDefinition = {
  key: 'clickup',
  name: 'ClickUp',
  operations: {
    list_spaces: {
      name: 'List Spaces',
      description: 'List spaces in a ClickUp team',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'ClickUp personal API token is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.clickup.com/api/v2/team/${teamId}/space`, {
            method: 'GET',
            headers: { Authorization: token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const err = (data as Record<string, unknown>)?.err as string; if (!response.ok) return { data, error: err || `ClickUp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { spaces: (data as Record<string, unknown>).spaces || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ClickUp request failed' } }
      },
    },
    list_tasks: {
      name: 'List Tasks',
      description: 'List tasks in a ClickUp list',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'ClickUp personal API token is required' }
        const listId = String(input.list_id || '')
        if (!listId) return { data: null, error: 'list_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.clickup.com/api/v2/list/${listId}/task`, {
            method: 'GET',
            headers: { Authorization: token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const err = (data as Record<string, unknown>)?.err as string; if (!response.ok) return { data, error: err || `ClickUp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { tasks: (data as Record<string, unknown>).tasks || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ClickUp request failed' } }
      },
    },
    create_task: {
      name: 'Create Task',
      description: 'Create a task in a ClickUp list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'ClickUp personal API token is required' }
        const listId = String(input.list_id || '')
        if (!listId) return { data: null, error: 'list_id is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name }
        if (input.description) body.description = String(input.description)
        if (input.assignee) body.assignee = Number(input.assignee)
        if (input.due_date) body.due_date = String(input.due_date)
        if (input.priority) body.priority = Number(input.priority)
        try {
          const response = await fetchWithoutRedirects(`https://api.clickup.com/api/v2/list/${listId}/task`, {
            method: 'POST',
            headers: { Authorization: token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const err = (data as Record<string, unknown>)?.err as string; if (!response.ok) return { data, error: err || `ClickUp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ClickUp request failed' } }
      },
    },
    update_task: {
      name: 'Update Task',
      description: 'Update a ClickUp task (e.g. change status). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'ClickUp personal API token is required' }
        const taskId = String(input.task_id || '')
        if (!taskId) return { data: null, error: 'task_id is required' }
        const body: Record<string, unknown> = {}
        if (input.name) body.name = String(input.name)
        if (input.description) body.description = String(input.description)
        if (input.status) body.status = String(input.status)
        if (input.due_date) body.due_date = String(input.due_date)
        try {
          const response = await fetchWithoutRedirects(`https://api.clickup.com/api/v2/task/${taskId}`, {
            method: 'PUT',
            headers: { Authorization: token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          const err = (data as Record<string, unknown>)?.err as string; if (!response.ok) return { data, error: err || `ClickUp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ClickUp request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.clickup.com/api/v2/user', {
        headers: { Authorization: token, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('clickup', probeError); return false }
  },
}

export default clickupConnector
