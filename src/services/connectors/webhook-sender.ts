import { fetchToPublicHost } from './http-client'
import { assertSafeOutboundUrl } from '@/lib/url-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Generic webhook sender. No auth required — sends to any URL.
 */
const BASE = '' // User-provided base URL

function webhook_sender_token(ctx: ConnectorContext): string {
  return ''
}

function webhook_sender_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function webhook_sender_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Webhook Sender API error ${status}`
}

const webhook_senderConnector: ConnectorDefinition = {
  key: 'webhook_sender',
  name: 'Webhook Sender',
  operations: {
    send: {
      name: 'Send Webhook',
      description: 'Send a POST to any URL. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = String(input.url || '')
        if (!url) return { data: null, error: 'URL is required' }
        try { assertSafeOutboundUrl(url) } catch { return { data: null, error: 'URL must be a public HTTPS URL' } }
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: webhook_sender_headers(webhook_sender_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: webhook_sender_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Webhook Sender request failed' }
        }
      },
    },
  },
}

export default webhook_senderConnector
