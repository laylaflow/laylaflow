import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Miro connector — uses OAuth2 access token (Bearer).
 * API: https://developers.miro.com/reference
 */
const MIRO_BASE = 'https://api.miro.com/v2'

const miroConnector: ConnectorDefinition = {
  key: 'miro',
  name: 'Miro',
  operations: {
    list_boards: {
      name: 'List Boards',
      description: 'List Miro boards accessible to the credential',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 50 })
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards?limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { boards: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
    get_board: {
      name: 'Get Board',
      description: 'Get a Miro board by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const boardId = String(input.board_id || '')
        if (!boardId) return { data: null, error: 'board_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards/${encodeURIComponent(boardId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { board: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
    create_board: {
      name: 'Create Board',
      description: 'Create a Miro board. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const name = String(input.name || '')
        if (!name) return { data: null, error: 'name is required' }
        const body: Record<string, unknown> = { name }
        if (input.description) body.description = String(input.description)
        if (input.sharing_policy && typeof input.sharing_policy === 'object') body.sharingPolicy = input.sharing_policy
        if (input.permission_policy && typeof input.permission_policy === 'object') body.permissionPolicy = input.permission_policy
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, board: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
    list_items: {
      name: 'List Items on Board',
      description: 'List widgets/items on a Miro board',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const boardId = String(input.board_id || '')
        if (!boardId) return { data: null, error: 'board_id is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards/${encodeURIComponent(boardId)}/items?limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { items: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
    create_sticky_note: {
      name: 'Create Sticky Note',
      description: 'Add a sticky note to a Miro board. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const boardId = String(input.board_id || '')
        if (!boardId) return { data: null, error: 'board_id is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const body: Record<string, unknown> = {
          data: { content, shape: String(input.shape || 'square') },
        }
        if (input.position && typeof input.position === 'object') body.position = input.position
        else body.position = { x: Math.round(Math.random() * 1000), y: Math.round(Math.random() * 1000) }
        if (input.style && typeof input.style === 'object') body.style = input.style
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards/${encodeURIComponent(boardId)}/sticky_notes`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, sticky: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
    create_text: {
      name: 'Create Text Widget',
      description: 'Add a text widget to a Miro board. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const boardId = String(input.board_id || '')
        if (!boardId) return { data: null, error: 'board_id is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const body: Record<string, unknown> = {
          data: { content },
        }
        if (input.position && typeof input.position === 'object') body.position = input.position
        else body.position = { x: Math.round(Math.random() * 1000), y: Math.round(Math.random() * 1000) }
        if (input.style && typeof input.style === 'object') body.style = input.style
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards/${encodeURIComponent(boardId)}/texts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, text: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
    list_team_members: {
      name: 'List Team Members',
      description: 'List Miro team members',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Miro OAuth access token is required' }
        const teamId = String(input.team_id || '')
        if (!teamId) return { data: null, error: 'team_id is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 50 })
        try {
          const response = await fetchWithoutRedirects(`${MIRO_BASE}/teams/${encodeURIComponent(teamId)}/team_members?limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errArr = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(errArr) && errArr.length > 0 ? String((errArr[0] as Record<string, unknown>).detail || '') : `Miro API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { members: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Miro request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards?limit=1`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('miro', probeError); return false }
  },
}

export default miroConnector
