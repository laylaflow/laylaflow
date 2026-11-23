import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Crisp customer messaging connector — uses a website token + auth token. API: https://docs.crisp.chat/guides/rest-api/
 */
const BASE = 'https://api.crisp.chat/v1'

function crisp_headers(ctx: ConnectorContext, json = false): Record<string, string> | null {
  let identifier = String(ctx.auth.identifier || ctx.auth.username || '')
  let key = String(ctx.auth.key || ctx.auth.password || '')
  const combined = String(ctx.auth.apiKey || '')
  if ((!identifier || !key) && combined.includes(':')) {
    const separator = combined.indexOf(':')
    identifier = combined.slice(0, separator)
    key = combined.slice(separator + 1)
  }
  if (!identifier || !key) return null
  const requestedTier = String(ctx.auth.tier || 'website')
  const tier = requestedTier === 'plugin' ? 'plugin' : 'website'
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Basic ${btoa(`${identifier}:${key}`)}`,
    'X-Crisp-Tier': tier,
  }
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
        const headers = crisp_headers(ctx)
        if (!headers) return { data: null, error: 'Crisp token identifier and key are required (save them as identifier/key or identifier:key)' }
        const url = `${BASE}/website/${String(input.website_id)}/conversations/${encodeURIComponent(String(input.page_number || 1))}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers,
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
        const headers = crisp_headers(ctx, true)
        if (!headers) return { data: null, error: 'Crisp token identifier and key are required (save them as identifier/key or identifier:key)' }
        const url = `${BASE}/website/${String(input.website_id)}/conversation/${encodeURIComponent(String(input.session_id))}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers,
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
        const headers = crisp_headers(ctx, true)
        if (!headers) return { data: null, error: 'Crisp token identifier and key are required (save them as identifier/key or identifier:key)' }
        const url = `${BASE}/website/${String(input.website_id)}/conversation/${encodeURIComponent(String(input.session_id))}/message`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers,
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
