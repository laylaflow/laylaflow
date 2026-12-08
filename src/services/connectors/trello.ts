import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Trello connector — uses API Key + Token (query params).
 * Auth: api_key and token passed as query parameters.
 * API: https://developer.atlassian.com/cloud/trello/rest/
 */
const trelloConnector: ConnectorDefinition = {
  key: 'trello',
  name: 'Trello',
  operations: {
    list_boards: {
      name: 'List Boards',
      description: 'List the user\'s Trello boards',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const { apiKey, token } = trelloAuth(ctx)
        if (!apiKey || !token) return { data: null, error: 'Trello API key and token are required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.trello.com/1/members/me/boards?key=${apiKey}&token=${token}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Trello API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { boards: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Trello request failed' } }
      },
    },
    list_cards: {
      name: 'List Cards on a Board',
      description: 'List cards on a Trello board',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, token } = trelloAuth(ctx)
        if (!apiKey || !token) return { data: null, error: 'Trello API key and token are required' }
        const boardId = String(input.board_id || '')
        if (!boardId) return { data: null, error: 'board_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.trello.com/1/boards/${boardId}/cards?key=${apiKey}&token=${token}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Trello API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { cards: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Trello request failed' } }
      },
    },
    create_card: {
      name: 'Create Card',
      description: 'Create a card on a Trello list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, token } = trelloAuth(ctx)
        if (!apiKey || !token) return { data: null, error: 'Trello API key and token are required' }
        const listId = String(input.idList || '')
        if (!listId) return { data: null, error: 'idList is required (the Trello list ID)' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body = new URLSearchParams({ key: apiKey, token, idList: listId, name, ...input.desc ? { desc: String(input.desc) } : {} })
        try {
          const response = await fetchWithoutRedirects('https://api.trello.com/1/cards', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: body.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Trello API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Trello request failed' } }
      },
    },
    update_card: {
      name: 'Update Card',
      description: 'Update a Trello card (e.g. move to a different list). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { apiKey, token } = trelloAuth(ctx)
        if (!apiKey || !token) return { data: null, error: 'Trello API key and token are required' }
        const cardId = String(input.card_id || '')
        if (!cardId) return { data: null, error: 'card_id is required' }
        const body = new URLSearchParams({ key: apiKey, token })
        if (input.name) body.set('name', String(input.name))
        if (input.desc) body.set('desc', String(input.desc))
        if (input.idList) body.set('idList', String(input.idList))
        if (input.closed !== undefined) body.set('closed', String(input.closed))
        try {
          const response = await fetchWithoutRedirects(`https://api.trello.com/1/cards/${cardId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: body.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Trello API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Trello request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { apiKey, token } = trelloAuth(ctx)
    if (!apiKey || !token) return false
    try {
      const response = await fetchWithoutRedirects(`https://api.trello.com/1/members/me?key=${apiKey}&token=${token}`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('trello', probeError); return false }
  },
}

function trelloAuth(ctx: ConnectorContext): { apiKey: string; token: string } {
  const apiKey = String((ctx.auth as Record<string, unknown>).apiKey || ctx.auth.apiKey || '')
  const token = String((ctx.auth as Record<string, unknown>).token || ctx.auth.password || '')
  return { apiKey, token }
}

export default trelloConnector
