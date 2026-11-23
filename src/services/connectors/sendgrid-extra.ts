import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * SendGrid extra operations. Uses an API key as a Bearer token. API: https://docs.sendgrid.com/
 */
const BASE = 'https://api.sendgrid.com/v3'

function sendgrid_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function sendgrid_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function sendgrid_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `SendGrid Extra API error ${status}`
}

const sendgrid_extraConnector: ConnectorDefinition = {
  key: 'sendgrid_extra',
  name: 'SendGrid Extra',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in SendGrid',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/marketing/contacts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: sendgrid_extra_headers(sendgrid_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: sendgrid_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'SendGrid Extra request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a contact by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/marketing/contacts/${String(input.contact_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: sendgrid_extra_headers(sendgrid_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: sendgrid_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'SendGrid Extra request failed' }
        }
      },
    },
    list_templates: {
      name: 'List Templates',
      description: 'List email templates',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/templates`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: sendgrid_extra_headers(sendgrid_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: sendgrid_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'SendGrid Extra request failed' }
        }
      },
    },
  },
}

export default sendgrid_extraConnector
