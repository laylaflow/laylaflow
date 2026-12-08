import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Mailchimp Transactional (Mandrill) email connector. Uses an API key. API: https://mailchimp.com/developer/transactional/
 */
const BASE = 'https://mandrillapp.com/api/1.0'

function mandrill_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function mandrill_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function mandrill_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Mailchimp Transactional (Mandrill) API error ${status}`
}

const mandrillConnector: ConnectorDefinition = {
  key: 'mandrill',
  name: 'Mailchimp Transactional (Mandrill)',
  operations: {
    send_message: {
      name: 'Send Transactional Email',
      description: 'Send a transactional email. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mandrill_token(ctx)
        if (!token) return { data: null, error: 'Mailchimp Transactional (Mandrill) API key is required' }
        const url = `${BASE}/messages/send.json`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: mandrill_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mandrill_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mailchimp Transactional (Mandrill) request failed' }
        }
      },
    },
    list_senders: {
      name: 'List Senders',
      description: 'List verified senders',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mandrill_token(ctx)
        if (!token) return { data: null, error: 'Mailchimp Transactional (Mandrill) API key is required' }
        const url = `${BASE}/users/senders.json`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: mandrill_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mandrill_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mailchimp Transactional (Mandrill) request failed' }
        }
      },
    },
    get_account_info: {
      name: 'Get Account Info',
      description: 'Get account info',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = mandrill_token(ctx)
        if (!token) return { data: null, error: 'Mailchimp Transactional (Mandrill) API key is required' }
        const url = `${BASE}/users/info.json`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: mandrill_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mandrill_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mailchimp Transactional (Mandrill) request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `get_account_info` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await mandrillConnector.operations.get_account_info.execute(ctx, {})
      if (result.error) { recordProbeFailure('mandrill', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('mandrill', probeError); return false }
  },
}

export default mandrillConnector
