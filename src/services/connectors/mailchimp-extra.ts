import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Mailchimp extra operations. Uses an API key. Base URL is the user Mailchimp data center.
 */
const BASE = '' // User-provided base URL

function mailchimp_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function mailchimp_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function mailchimp_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Mailchimp Extra API error ${status}`
}

const mailchimp_extraConnector: ConnectorDefinition = {
  key: 'mailchimp_extra',
  name: 'Mailchimp Extra',
  operations: {
    list_campaigns: {
      name: 'List Campaigns',
      description: 'List campaigns in Mailchimp',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Mailchimp Extra base URL is required' }
        const url = `${baseUrl}/3.0/campaigns`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: mailchimp_extra_headers(mailchimp_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mailchimp_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mailchimp Extra request failed' }
        }
      },
    },
    get_campaign: {
      name: 'Get Campaign',
      description: 'Get a campaign by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Mailchimp Extra base URL is required' }
        const url = `${baseUrl}/3.0/campaigns/${String(input.campaign_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: mailchimp_extra_headers(mailchimp_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mailchimp_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mailchimp Extra request failed' }
        }
      },
    },
    list_segments: {
      name: 'List Segments',
      description: 'List segments for a list',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const baseUrl = String((ctx.auth as Record<string, unknown>).baseUrl || input.baseUrl || '')
        if (!baseUrl) return { data: null, error: 'Mailchimp Extra base URL is required' }
        const url = `${baseUrl}/3.0/lists/${String(input.list_id)}/segments`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: mailchimp_extra_headers(mailchimp_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: mailchimp_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Mailchimp Extra request failed' }
        }
      },
    },
  },
}

export default mailchimp_extraConnector
