import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Monday.com Updates connector — complements the core monday connector with
 * a focused update and activity-log surface. Auth is a Monday.com personal
 * API token (Bearer) or short-lived OAuth2 access token; every operation is
 * a GraphQL query or mutation against the single https://api.monday.com/v2 endpoint.
 * API: https://developer.monday.com/api-reference/reference
 */
const MONDAY_GRAPHQL = 'https://api.monday.com/v2'

function mondayToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function mondayHeaders(ctx: ConnectorContext, token: string): Record<string, string> {
  const authorization = ctx.auth.accessToken ? `Bearer ${token}` : token
  return { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json', 'API-Version': '2026-10' }
}

/** Pull the first Monday GraphQL error message out of the {errors:[{message}]} shape. */
function mondayErrorMessage(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const root = data as Record<string, unknown>
  const errors = root.errors
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0]
    if (first && typeof first === 'object') {
      const message = (first as Record<string, unknown>).message
      if (typeof message === 'string') return message
    }
  }
  return ''
}

async function mondayGraphQL(ctx: ConnectorContext, query: string, variables: Record<string, unknown> = {}): Promise<ConnectorResponse> {
  const token = mondayToken(ctx)
  if (!token) return { data: null, error: 'Monday.com API token is required' }
  try {
    const response = await fetchWithoutRedirects(MONDAY_GRAPHQL, {
      method: 'POST',
      headers: mondayHeaders(ctx, token),
      body: JSON.stringify({ query, variables }),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const msg = mondayErrorMessage(data)
      return { data: null, error: msg || `Monday.com API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    const graphqlError = mondayErrorMessage(data)
    if (graphqlError) return { data: null, error: graphqlError }
    const root = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
    const result = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as Record<string, unknown> : null
    if (!result) return { data, error: 'Monday.com GraphQL response did not contain data' }
    return { data: { result } }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Monday.com request failed' }
  }
}

const mondayUpdatesConnector: ConnectorDefinition = {
  key: 'monday_updates',
  name: 'Monday.com Updates',
  operations: {
    list_updates: {
      name: 'List Updates',
      description: 'List recent updates across Monday.com (optionally scoped to a board)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const limit = clampPageSize(input.limit ?? 25, { fallback: 25, max: 100 })
        const boardId = String(input.board_id || '').trim()
        const hasBoard = Boolean(boardId)
        const query = hasBoard
          ? `query ($boardId: [ID!]!, $limit: Int!) { boards(ids: $boardId) { updates(limit: $limit) { id body created_at creator { id name } } } }`
          : `query ($limit: Int!) { updates(limit: $limit) { id body created_at creator { id name } } }`
        const variables = hasBoard ? { boardId: [boardId], limit } : { limit }
        return mondayGraphQL(ctx, query, variables)
      },
    },
    create_update: {
      name: 'Create Update',
      description: 'Post an update to a Monday.com item. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const itemId = String(input.item_id || '').trim()
        if (!itemId) return { data: null, error: 'item_id is required' }
        const body = String(input.body || '')
        if (!body) return { data: null, error: 'body (update text) is required' }
        const variables: Record<string, unknown> = { itemId, body: String(body) }
        const mutation = `mutation ($itemId: ID!, $body: String!) { create_update(item_id: $itemId, body: $body) { id body created_at creator { id name } } }`
        return mondayGraphQL(ctx, mutation, variables)
      },
    },
    list_activity: {
      name: 'List Activity',
      description: 'List activity log entries on a Monday.com board',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const boardId = String(input.board_id || '').trim()
        if (!boardId) return { data: null, error: 'board_id is required' }
        const limit = clampPageSize(input.limit ?? 25, { fallback: 25, max: 100 })
        const variables = { boardId: [boardId], limit }
        const query = `query ($boardId: [ID!]!, $limit: Int!) { boards(ids: $boardId) { activity_logs(limit: $limit) { id event entity data created_at user_id } } }`
        return mondayGraphQL(ctx, query, variables)
      },
    },
    create_notification: {
      name: 'Create Notification',
      description: 'Send a notification to a Monday.com user. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const userId = String(input.user_id || '').trim()
        if (!userId) return { data: null, error: 'user_id is required' }
        const targetId = String(input.target_id || '').trim()
        if (!targetId) return { data: null, error: 'target_id is required' }
        const text = String(input.text || '').trim()
        if (!text) return { data: null, error: 'text (notification text) is required' }
        const requestedType = String(input.target_type || 'project').toLowerCase()
        const targetType = requestedType === 'post' || requestedType === 'update' || requestedType === 'reply'
          ? 'Post'
          : requestedType === 'project' || requestedType === 'item' || requestedType === 'board'
            ? 'Project'
            : ''
        if (!targetType) return { data: null, error: 'target_type must be Post or Project' }
        const variables: Record<string, unknown> = { userId, targetId, text, targetType }
        const mutation = `mutation ($userId: ID!, $targetId: ID!, $text: String!, $targetType: NotificationTargetType!) { create_notification(user_id: $userId, target_id: $targetId, text: $text, target_type: $targetType) { text } }`
        return mondayGraphQL(ctx, mutation, variables)
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = mondayToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(MONDAY_GRAPHQL, {
        method: 'POST',
        headers: mondayHeaders(ctx, token),
        body: JSON.stringify({ query: 'query { me { id name } }' }),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) return false
      const data = await readBoundedJson<unknown>(response)
      return Boolean(data && typeof data === 'object' && !Array.isArray(data) && !(data as Record<string, unknown>).errors)
    } catch (probeError) {
      recordProbeFailure('monday_updates', probeError)
      return false
    }
  },
}

export default mondayUpdatesConnector
