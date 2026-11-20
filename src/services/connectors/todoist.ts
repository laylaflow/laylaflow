import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Todoist workflow connector — lets a FlowPilot workflow create and manage
 * Todoist tasks (used in #137 — WhatsApp voice note to categorized to-do
 * list, and #150 — daily habit & goal check-in accountability bot).
 *
 * Auth: a Todoist API token (Bearer). The customer finds it in Todoist's
 * settings (Developer tab) and stores it as the connector credential
 * (api_key auth type). API: https://developer.todoist.com/guides/
 *
 * Operations cover the 150-template library's needs: get_task, create_task,
 * list_tasks, complete_task, list_projects.
 */
const todoistConnector: ConnectorDefinition = {
  key: 'todoist',
  name: 'Todoist',
  operations: {
    get_task: {
      name: 'Get Task',
      description: 'Get a single Todoist task by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Todoist API token is required' }
        const taskId = String(input.task_id || '')
        if (!taskId) return { data: null, error: 'task_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.todoist.com/rest/v2/tasks/${encodeURIComponent(taskId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Todoist API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist request failed' }
        }
      },
    },
    create_task: {
      name: 'Create Task',
      description: 'Create a Todoist task. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Todoist API token is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content (the task text) is required' }

        const body: Record<string, unknown> = { content: String(content) }
        if (input.project_id) body.project_id = String(input.project_id)
        if (input.section_id) body.section_id = String(input.section_id)
        if (input.parent_id) body.parent_id = String(input.parent_id)
        if (input.order) body.order = Number(input.order)
        if (input.labels && Array.isArray(input.labels)) body.labels = input.labels
        if (input.priority) body.priority = Number(input.priority)
        if (input.due_string) body.due_string = String(input.due_string)
        if (input.due_date) body.due_date = String(input.due_date)
        if (input.due_datetime) body.due_datetime = String(input.due_datetime)
        if (input.due_lang) body.due_lang = String(input.due_lang)
        if (input.assignee_id) body.assignee_id = String(input.assignee_id)

        try {
          const response = await fetchWithoutRedirects('https://api.todoist.com/rest/v2/tasks', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Todoist API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist request failed' }
        }
      },
    },
    list_tasks: {
      name: 'List Tasks',
      description: 'List active Todoist tasks, optionally filtered by project_id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Todoist API token is required' }
        const params = new URLSearchParams()
        if (input.project_id) params.set('project_id', String(input.project_id))
        if (input.section_id) params.set('section_id', String(input.section_id))
        if (input.label) params.set('label', String(input.label))
        if (input.filter) params.set('filter', String(input.filter))

        try {
          const url = `https://api.todoist.com/rest/v2/tasks${params.toString() ? '?' + params.toString() : ''}`
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Todoist API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { tasks: Array.isArray(data) ? data : [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist request failed' }
        }
      },
    },
    complete_task: {
      name: 'Complete Task',
      description: 'Mark a Todoist task as complete. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Todoist API token is required' }
        const taskId = String(input.task_id || '')
        if (!taskId) return { data: null, error: 'task_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.todoist.com/rest/v2/tasks/${encodeURIComponent(taskId)}/close`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (response.status === 204) return { data: { completed: true, task_id: taskId } }
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Todoist API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { completed: true, task_id: taskId } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist request failed' }
        }
      },
    },
    list_projects: {
      name: 'List Projects',
      description: 'List the user\'s Todoist projects',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Todoist API token is required' }

        try {
          const response = await fetchWithoutRedirects('https://api.todoist.com/rest/v2/projects', {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || `Todoist API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { projects: Array.isArray(data) ? data : [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.todoist.com/rest/v2/projects', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('todoist', probeError)
      return false
    }
  },
}

export default todoistConnector
