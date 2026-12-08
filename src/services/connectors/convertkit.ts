import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * ConvertKit (Kit) connector — uses API key + API secret.
 * API key for read operations in query string; API secret for write operations.
 * API: https://developers.kit.com/
 */
const convertkitConnector: ConnectorDefinition = {
  key: 'convertkit',
  name: 'ConvertKit',
  operations: {
    list_subscribers: {
      name: 'List Subscribers',
      description: 'List ConvertKit subscribers',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ConvertKit API key is required' }
        const page = clampPageSize(input.page, { fallback: 1, max: 1000 })
        try {
          const response = await fetchWithoutRedirects(`https://api.kit.com/v4/subscribers?api_secret=${encodeURIComponent(apiKey)}&page=${page}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(err) && err.length > 0 ? String((err[0] as Record<string, unknown>).message || '') : `ConvertKit API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscribers: (data as Record<string, unknown>).subscribers || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ConvertKit request failed' } }
      },
    },
    add_subscriber: {
      name: 'Add Subscriber',
      description: 'Add a subscriber to a form. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ConvertKit API key is required' }
        const formId = String(input.form_id || '')
        if (!formId) return { data: null, error: 'form_id is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = { api_secret: apiKey, email }
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.fields && typeof input.fields === 'object') body.fields = input.fields
        try {
          const response = await fetchWithoutRedirects(`https://api.kit.com/v4/forms/${formId}/subscribe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(err) && err.length > 0 ? String((err[0] as Record<string, unknown>).message || '') : `ConvertKit API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ConvertKit request failed' } }
      },
    },
    list_forms: {
      name: 'List Forms',
      description: 'List ConvertKit forms',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ConvertKit API key is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.kit.com/v4/forms?api_secret=${encodeURIComponent(apiKey)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `ConvertKit API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { forms: (data as Record<string, unknown>).forms || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ConvertKit request failed' } }
      },
    },
    list_tags: {
      name: 'List Tags',
      description: 'List ConvertKit tags',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ConvertKit API key is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.kit.com/v4/tags?api_secret=${encodeURIComponent(apiKey)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `ConvertKit API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { tags: (data as Record<string, unknown>).tags || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ConvertKit request failed' } }
      },
    },
    add_tag: {
      name: 'Add Tag to Subscriber',
      description: 'Tag a subscriber. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ConvertKit API key is required' }
        const tagId = String(input.tag_id || '')
        if (!tagId) return { data: null, error: 'tag_id is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.kit.com/v4/tags/${tagId}/subscribe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ api_secret: apiKey, email_address: email }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(err) && err.length > 0 ? String((err[0] as Record<string, unknown>).message || '') : `ConvertKit API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { subscription: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ConvertKit request failed' } }
      },
    },
    send_broadcast: {
      name: 'Send Broadcast',
      description: 'Send a broadcast email to subscribers. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'ConvertKit API key is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const body: Record<string, unknown> = {
          api_secret: apiKey,
          subject,
          content,
        }
        if (input.subscriber_ids) body.subscriber_ids = String(input.subscriber_ids)
        try {
          const response = await fetchWithoutRedirects('https://api.kit.com/v4/broadcasts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.errors; const errMsg = Array.isArray(err) && err.length > 0 ? String((err[0] as Record<string, unknown>).message || '') : `ConvertKit API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { broadcast: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'ConvertKit request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) return false
    try {
      const response = await fetchWithoutRedirects(`https://api.kit.com/v4/account?api_secret=${encodeURIComponent(apiKey)}`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('convertkit', probeError); return false }
  },
}

export default convertkitConnector
