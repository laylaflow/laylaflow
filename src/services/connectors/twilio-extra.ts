import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Twilio extra operations. Uses Account SID + Auth Token. API: https://www.twilio.com/docs/api
 */
const BASE = 'https://api.twilio.com/2010-04-01'

function twilio_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function twilio_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function twilio_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Twilio Extra API error ${status}`
}

const twilio_extraConnector: ConnectorDefinition = {
  key: 'twilio_extra',
  name: 'Twilio Extra',
  operations: {
    list_calls: {
      name: 'List Calls',
      description: 'List calls in Twilio',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/Accounts/${String(input.account_sid)}/Calls.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: twilio_extra_headers(twilio_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: twilio_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio Extra request failed' }
        }
      },
    },
    get_call: {
      name: 'Get Call',
      description: 'Get a call by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/Accounts/${String(input.account_sid)}/Calls/${String(input.call_sid)}.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: twilio_extra_headers(twilio_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: twilio_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio Extra request failed' }
        }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List SMS messages',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/Accounts/${String(input.account_sid)}/Messages.json`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: twilio_extra_headers(twilio_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: twilio_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio Extra request failed' }
        }
      },
    },
  },
}

export default twilio_extraConnector
