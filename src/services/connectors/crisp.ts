import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Crisp customer messaging connector — uses a website token + auth token. API: https://docs.crisp.chat/guides/rest-api/
 */
const BASE = 'https://api.crisp.chat/v1'

function crisp_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function crisp_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function crisp_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Crisp API error ${status}`
}

const crispConnector: ConnectorDefinition = {
  key: 'crisp',
  name: 'Crisp',
  operations: {
    list_conversations: {
      name: 'List Conversations',
      description: 'List conversations for a website',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = crisp_token(ctx)
        if (!token) return { data: null, error: 'Crisp API key is required' }
        const url = `${BASE}/website/${String(input.website_id)}/conversations`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: crisp_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: crisp_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Crisp request failed' }
        }
      },
    },
    get_conversation: {
      name: 'Get Conversation',
      description: 'Get a specific conversation',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = crisp_token(ctx)
        if (!token) return { data: null, error: 'Crisp API key is required' }
        const url = `${BASE}/website/${String(input.website_id)}/conversations/${String(input.session_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: crisp_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: crisp_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Crisp request failed' }
        }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Send a message in a conversation. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = crisp_token(ctx)
        if (!token) return { data: null, error: 'Crisp API key is required' }
        const url = `${BASE}/website/${String(input.website_id)}/conversations/${String(input.session_id)}/messages`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: crisp_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: crisp_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Crisp request failed' }
        }
      },
    },
  },
}

export default crispConnector
