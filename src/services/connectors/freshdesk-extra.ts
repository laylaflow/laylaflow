import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Freshdesk extra operations. Uses an API key. Base URL is the user Freshdesk instance.
 */
const BASE = '' // User-provided base URL

function freshdesk_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function freshdesk_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function freshdesk_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Freshdesk Extra API error ${status}`
}

const freshdesk_extraConnector: ConnectorDefinition = {
  key: 'freshdesk_extra',
  name: 'Freshdesk Extra',
  operations: {
    list_tickets: {
      name: 'List Tickets',
      description: 'List tickets in Freshdesk',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Freshdesk Extra base URL is required' }
        const url = `${baseUrl}/api/v2/tickets`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: freshdesk_extra_headers(freshdesk_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: freshdesk_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk Extra request failed' }
        }
      },
    },
    get_ticket: {
      name: 'Get Ticket',
      description: 'Get a ticket by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Freshdesk Extra base URL is required' }
        const url = `${baseUrl}/api/v2/tickets/${String(input.ticket_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: freshdesk_extra_headers(freshdesk_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: freshdesk_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk Extra request failed' }
        }
      },
    },
    list_agents: {
      name: 'List Agents',
      description: 'List agents in Freshdesk',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Freshdesk Extra base URL is required' }
        const url = `${baseUrl}/api/v2/agents`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: freshdesk_extra_headers(freshdesk_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: freshdesk_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Freshdesk Extra request failed' }
        }
      },
    },
  },
}

export default freshdesk_extraConnector
