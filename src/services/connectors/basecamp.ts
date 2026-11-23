import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Basecamp 4 connector — uses OAuth2 (Bearer).
 * API: https://github.com/basecamp/api/blob/master/sections/authentication.md
 */
const BASECAMP_BASE = 'https://3.basecampapi.com'

const basecampConnector: ConnectorDefinition = {
  key: 'basecamp',
  name: 'Basecamp',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List Basecamp projects',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
        if (!token || !accountId) return { data: null, error: 'Basecamp OAuth access token and account_id are required' }
        try {
          const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/projects.json`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Basecamp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { projects: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Basecamp request failed' } }
      },
    },
    list_todos: {
      name: 'List To-Dos',
      description: 'List to-dos in a Basecamp project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
        if (!token || !accountId) return { data: null, error: 'Basecamp OAuth access token and account_id are required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const setId = String(input.todolist_id || '')
        if (!setId) return { data: null, error: 'todolist_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/buckets/${projectId}/todolists/${setId}/todos.json`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Basecamp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { todos: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Basecamp request failed' } }
      },
    },
    create_todo: {
      name: 'Create To-Do',
      description: 'Create a to-do in a Basecamp to-do list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
        if (!token || !accountId) return { data: null, error: 'Basecamp OAuth access token and account_id are required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const setId = String(input.todolist_id || '')
        if (!setId) return { data: null, error: 'todolist_id is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const body: Record<string, unknown> = { content }
        if (input.assignee_ids && Array.isArray(input.assignee_ids)) body.assignee_ids = input.assignee_ids
        if (input.due_on) body.due_on = String(input.due_on)
        if (input.description) body.description = String(input.description)
        try {
          const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/buckets/${projectId}/todolists/${setId}/todos.json`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Basecamp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { todo: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Basecamp request failed' } }
      },
    },
    complete_todo: {
      name: 'Complete To-Do',
      description: 'Mark a Basecamp to-do as complete. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
        if (!token || !accountId) return { data: null, error: 'Basecamp OAuth access token and account_id are required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const todoId = String(input.todo_id || '')
        if (!todoId) return { data: null, error: 'todo_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/buckets/${projectId}/todos/${todoId}/completion.json`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) return { data: null, error: `Basecamp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { todo_id: todoId, completed: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Basecamp request failed' } }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List messages in a Basecamp project message board',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
        if (!token || !accountId) return { data: null, error: 'Basecamp OAuth access token and account_id are required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/buckets/${projectId}/message_boards/1/messages.json`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Basecamp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { messages: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Basecamp request failed' } }
      },
    },
    create_message: {
      name: 'Create Message',
      description: 'Post a message to a Basecamp project. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
        if (!token || !accountId) return { data: null, error: 'Basecamp OAuth access token and account_id are required' }
        const projectId = String(input.project_id || '')
        if (!projectId) return { data: null, error: 'project_id is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const body = { subject, content }
        try {
          const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/buckets/${projectId}/message_boards/1/messages.json`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Basecamp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Basecamp request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || '')
    if (!token || !accountId) return false
    try {
      const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${accountId}/projects.json`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('basecamp', probeError); return false }
  },
}

export default basecampConnector
