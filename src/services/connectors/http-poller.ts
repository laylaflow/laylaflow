import { fetchToPublicHost } from './http-client'
import { assertSafeOutboundUrl } from '@/lib/url-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Generic HTTP poller. No auth required — polls any URL on a schedule.
 */
const BASE = '' // User-provided base URL

function http_poller_token(ctx: ConnectorContext): string {
  return ''
}

function http_poller_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function http_poller_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `HTTP Poller API error ${status}`
}

const http_pollerConnector: ConnectorDefinition = {
  key: 'http_poller',
  name: 'HTTP Poller',
  operations: {
    poll: {
      name: 'Poll URL',
      description: 'Poll any URL and return the response',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = String(input.url || '')
        if (!url) return { data: null, error: 'URL is required' }
        try { assertSafeOutboundUrl(url) } catch { return { data: null, error: 'URL must be a public HTTPS URL' } }
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: http_poller_headers(http_poller_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: http_poller_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HTTP Poller request failed' }
        }
      },
    },
  },
}

export default http_pollerConnector
