import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Monday.com connector — uses a personal API token (Bearer) or
 * short-lived access token from OAuth2.
 * API: https://developer.monday.com/api-reference/reference
 * Monday's API is GraphQL; this connector wraps the common operations.
 */
const MONDAY_BASE = 'https://api.monday.com/v2'

async function mondayGraphQL(ctx: ConnectorContext, query: string, variables: Record<string, unknown> = {}): Promise<ConnectorResponse> {
  const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
  if (!token) return { data: null, error: 'Monday.com API token is required' }
  try {
    const response = await fetchWithoutRedirects(MONDAY_BASE, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response)
    if (!response.ok) {
      const errArr = (data as Record<string, unknown>)?.errors as unknown[] | undefined
      const errObj = errArr && errArr.length > 0 ? (errArr[0] as Record<string, unknown>) : undefined
      const errMsg = errObj && typeof errObj.message === 'string' ? errObj.message : `Monday.com API error ${response.status}`
      return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    const errors = (data as Record<string, unknown>)?.errors
    if (Array.isArray(errors) && errors.length > 0) {
      const errMsg = String((errors[0] as Record<string, unknown>).message || 'Monday.com GraphQL error')
      return { data, error: errMsg }
    }
    return { data: { result: (data as Record<string, unknown>).data } }
  } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Monday.com request failed' } }
}

const mondayConnector: ConnectorDefinition = {
  key: 'monday',
  name: 'Monday.com',
  operations: {
    list_boards: {
      name: 'List Boards',
      description: 'List Monday.com boards',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const limit = clampPageSize(input.limit, { fallback: 50, max: 1000 })
        const query = `query { boards(limit: ${limit}) { id name description state } }`
        return mondayGraphQL(ctx, query)
      },
    },
    list_items: {
      name: 'List Items',
      description: 'List items on a Monday.com board',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const boardId = Number(input.board_id)
        if (!Number.isFinite(boardId) || boardId <= 0) return { data: null, error: 'board_id is required (number)' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 1000 })
        const query = `query ($boardId: [Int!]!) { boards(ids: $boardId) { items(limit: ${limit}) { id name state group { title } } } }`
        return mondayGraphQL(ctx, query, { boardId })
      },
    },
    create_item: {
      name: 'Create Item',
      description: 'Create an item on a Monday.com board. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const boardId = Number(input.board_id)
        if (!Number.isFinite(boardId) || boardId <= 0) return { data: null, error: 'board_id is required (number)' }
        const itemName = String(input.item_name || '')
        if (!itemName) return { data: null, error: 'item_name is required' }
        const variables: Record<string, unknown> = { boardId, itemName }
        const mutation = `mutation ($boardId: Int!, $itemName: String!, $groupId: String) { create_item(board_id: $boardId, item_name: $itemName, group_id: $groupId) { id name } }`
        if (input.group_id) variables.groupId = String(input.group_id)
        return mondayGraphQL(ctx, mutation, variables)
      },
    },
    update_item: {
      name: 'Update Item',
      description: 'Update a column value on a Monday.com item. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const boardId = Number(input.board_id)
        if (!Number.isFinite(boardId) || boardId <= 0) return { data: null, error: 'board_id is required (number)' }
        const itemId = Number(input.item_id)
        if (!Number.isFinite(itemId) || itemId <= 0) return { data: null, error: 'item_id is required (number)' }
        const columnValues = String(input.column_values || '')
        if (!columnValues) return { data: null, error: 'column_values (JSON string) is required' }
        const variables: Record<string, unknown> = { boardId, itemId, columnValues }
        const mutation = `mutation ($boardId: Int!, $itemId: Int!, $columnValues: JSON!) { change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues) { id name } }`
        return mondayGraphQL(ctx, mutation, variables)
      },
    },
    list_teams: {
      name: 'List Teams',
      description: 'List Monday.com teams',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const query = `query { teams { id name } }`
        return mondayGraphQL(ctx, query)
      },
    },
    list_users: {
      name: 'List Users',
      description: 'List Monday.com users',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const query = `query { users { id name email } }`
        return mondayGraphQL(ctx, query)
      },
    },
    archive_item: {
      name: 'Archive Item',
      description: 'Archive an item on a Monday.com board. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const itemId = Number(input.item_id)
        if (!Number.isFinite(itemId) || itemId <= 0) return { data: null, error: 'item_id is required (number)' }
        const mutation = `mutation ($itemId: Int!) { archive_item(item_id: $itemId) { id } }`
        return mondayGraphQL(ctx, mutation, { itemId })
      },
    },
    create_subitem: {
      name: 'Create Subitem',
      description: 'Create a subitem under a Monday.com parent item. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const parentId = Number(input.parent_item_id)
        if (!Number.isFinite(parentId) || parentId <= 0) return { data: null, error: 'parent_item_id is required (number)' }
        const subitemName = String(input.subitem_name || '')
        if (!subitemName) return { data: null, error: 'subitem_name is required' }
        const mutation = `mutation ($parentId: Int!, $subitemName: String!) { create_subitem(parent_item_id: $parentId, item_name: $subitemName) { id name } }`
        return mondayGraphQL(ctx, mutation, { parentId, subitemName })
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(MONDAY_BASE, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: 'query { me { id name } }' }),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('monday', probeError); return false }
  },
}

export default mondayConnector
