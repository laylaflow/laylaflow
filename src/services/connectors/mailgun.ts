import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Mailgun connector — uses a private API key (HTTP Basic with 'api' as username).
 * The sending domain comes from the credential's `domain` field (e.g. mg.example.com).
 * The region (US/EU) comes from the credential's `region` field (default: US).
 * API: https://documentation.mailgun.com/en/latest/api_reference.html
 */
const MAILGUN_US_BASE = 'https://api.mailgun.net/v3'
const MAILGUN_EU_BASE = 'https://api.eu.mailgun.net/v3'

function mailgunBase(ctx: ConnectorContext): string {
  const region = String((ctx.auth as Record<string, unknown>).region || '').toLowerCase()
  return region === 'eu' ? MAILGUN_EU_BASE : MAILGUN_US_BASE
}

const mailgunConnector: ConnectorDefinition = {
  key: 'mailgun',
  name: 'Mailgun',
  operations: {
    send_email: {
      name: 'Send Email',
      description: 'Send a transactional email via Mailgun. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Mailgun API key is required' }
        const domain = String((ctx.auth as Record<string, unknown>).domain || (ctx.auth as Record<string, unknown>).site || '')
        if (!domain) return { data: null, error: 'Mailgun sending domain is required (set on the credential as "domain", e.g. mg.example.com)' }
        const from = String(input.from || '')
        if (!from) return { data: null, error: 'from is required' }
        const to = String(input.to || '')
        if (!to) return { data: null, error: 'to is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const params = new URLSearchParams()
        params.set('from', from)
        params.set('to', to)
        params.set('subject', subject)
        if (input.cc) params.set('cc', String(input.cc))
        if (input.bcc) params.set('bcc', String(input.bcc))
        if (input.text) params.set('text', String(input.text))
        if (input.html) params.set('html', String(input.html))
        if (input.tag) params.set('o:tag', String(input.tag))
        if (input.campaign_id) params.set('o:campaign', String(input.campaign_id))
        try {
          const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/${encodeURIComponent(domain)}/messages`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: params.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Mailgun API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailgun request failed' } }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List Mailgun events (delivered, opened, clicked, etc.)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Mailgun API key is required' }
        const domain = String((ctx.auth as Record<string, unknown>).domain || (ctx.auth as Record<string, unknown>).site || '')
        if (!domain) return { data: null, error: 'Mailgun sending domain is required (set as "domain")' }
        const limit = clampPageSize(input.limit, { fallback: 100, max: 300 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.event) params.set('event', String(input.event))
        if (input.begin) params.set('begin', String(input.begin))
        if (input.end) params.set('end', String(input.end))
        try {
          const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/${encodeURIComponent(domain)}/events?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Mailgun API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { events: (data as Record<string, unknown>).items || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailgun request failed' } }
      },
    },
    list_routes: {
      name: 'List Routes',
      description: 'List Mailgun inbound routes',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Mailgun API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/routes?limit=100`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Mailgun API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { routes: (data as Record<string, unknown>).items || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailgun request failed' } }
      },
    },
    list_mailing_lists: {
      name: 'List Mailing Lists',
      description: 'List Mailgun mailing lists',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Mailgun API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/lists/pages?limit=100`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Mailgun API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { lists: (data as Record<string, unknown>).items || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailgun request failed' } }
      },
    },
    add_list_member: {
      name: 'Add Mailing List Member',
      description: 'Subscribe an address to a Mailgun mailing list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Mailgun API key is required' }
        const listAddress = String(input.list_address || '')
        if (!listAddress) return { data: null, error: 'list_address is required (the mailing list email)' }
        const address = String(input.address || '')
        if (!address) return { data: null, error: 'address (the subscriber email) is required' }
        const params = new URLSearchParams({ address, subscribed: 'yes' })
        if (input.name) params.set('name', String(input.name))
        if (input.vars && typeof input.vars === 'object') params.set('vars', JSON.stringify(input.vars))
        try {
          const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/lists/${encodeURIComponent(listAddress)}/members`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: params.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Mailgun API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { member: (data as Record<string, unknown>).member || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailgun request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) return false
    const domain = String((ctx.auth as Record<string, unknown>).domain || '')
    if (!domain) return false
    try {
      const response = await fetchWithoutRedirects(`${mailgunBase(ctx)}/${encodeURIComponent(domain)}/stats/total?duration=1h`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`api:${apiKey}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('mailgun', probeError); return false }
  },
}

export default mailgunConnector
