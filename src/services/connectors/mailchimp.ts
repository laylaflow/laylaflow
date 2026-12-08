import { fetchWithoutRedirects } from './http-client'
import { mailchimpDataCenter } from './host-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Mailchimp connector — uses API Key auth.
 * The API key is shaped "anystring-us21" where the suffix is the data center.
 * API: https://mailchimp.com/developer/marketing/api/
 */
const mailchimpConnector: ConnectorDefinition = {
  key: 'mailchimp',
  name: 'Mailchimp',
  operations: {
    list_lists: {
      name: 'List Audiences',
      description: 'List all Mailchimp audiences (mailing lists)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, dc } = mailchimpAuth(ctx)
        if (!token) return { data: null, error: 'Mailchimp API key is required' }
        if (!dc) return { data: null, error: 'Mailchimp data center is required (the suffix of your API key, e.g. us21)' }
        const count = clampPageSize(input.count, { fallback: 10, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://${dc}.api.mailchimp.com/3.0/lists?count=${count}`, {
            method: 'GET',
            headers: { Authorization: `Basic ${btoa(`anystring:${token}`)}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: (data as Record<string, unknown>)?.detail as string || `Mailchimp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lists: (data as Record<string, unknown>).lists || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailchimp request failed' } }
      },
    },
    add_member: {
      name: 'Add Member to List',
      description: 'Add a subscriber to a Mailchimp audience. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, dc } = mailchimpAuth(ctx)
        if (!token || !dc) return { data: null, error: 'Mailchimp API key and data center are required' }
        const listId = String(input.list_id || '')
        if (!listId) return { data: null, error: 'list_id is required' }
        const email = String(input.email_address || '')
        if (!email) return { data: null, error: 'email_address is required' }
        const body: Record<string, unknown> = { email_address: email, status: String(input.status || 'subscribed') }
        if (input.merge_fields && typeof input.merge_fields === 'object') body.merge_fields = input.merge_fields
        if (input.tags && Array.isArray(input.tags)) body.tags = input.tags
        try {
          const response = await fetchWithoutRedirects(`https://${dc}.api.mailchimp.com/3.0/lists/${listId}/members`, {
            method: 'POST',
            headers: { Authorization: `Basic ${btoa(`anystring:${token}`)}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: (data as Record<string, unknown>)?.detail as string || `Mailchimp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailchimp request failed' } }
      },
    },
    list_campaigns: {
      name: 'List Campaigns',
      description: 'List recent Mailchimp campaigns',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, dc } = mailchimpAuth(ctx)
        if (!token || !dc) return { data: null, error: 'Mailchimp API key and data center are required' }
        const count = clampPageSize(input.count, { fallback: 10, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://${dc}.api.mailchimp.com/3.0/campaigns?count=${count}`, {
            method: 'GET',
            headers: { Authorization: `Basic ${btoa(`anystring:${token}`)}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: (data as Record<string, unknown>)?.detail as string || `Mailchimp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { campaigns: (data as Record<string, unknown>).campaigns || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailchimp request failed' } }
      },
    },
    create_campaign: {
      name: 'Create Campaign',
      description: 'Create a new Mailchimp campaign. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const { token, dc } = mailchimpAuth(ctx)
        if (!token || !dc) return { data: null, error: 'Mailchimp API key and data center are required' }
        const listId = String(input.list_id || '')
        if (!listId) return { data: null, error: 'list_id is required' }
        const type = String(input.type || 'regular')
        const body: Record<string, unknown> = { type, recipients: { list_id: listId } }
        if (input.settings && typeof input.settings === 'object') body.settings = input.settings
        try {
          const response = await fetchWithoutRedirects(`https://${dc}.api.mailchimp.com/3.0/campaigns`, {
            method: 'POST',
            headers: { Authorization: `Basic ${btoa(`anystring:${token}`)}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: (data as Record<string, unknown>)?.detail as string || `Mailchimp API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mailchimp request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const { token, dc } = mailchimpAuth(ctx)
    if (!token || !dc) return false
    try {
      const response = await fetchWithoutRedirects(`https://${dc}.api.mailchimp.com/3.0/ping`, {
        headers: { Authorization: `Basic ${btoa(`anystring:${token}`)}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('mailchimp', probeError); return false }
  },
}

function mailchimpAuth(ctx: ConnectorContext): { token: string; dc: string } {
  const token = String(ctx.auth.apiKey || '')
  // The data center is the suffix of the API key (e.g. "us21" from "key-us21")
  // OR stored separately on the credential as "dc"
  // It becomes the host prefix (https://<dc>.api.mailchimp.com), so only "us21"-style values pass.
  const dc = mailchimpDataCenter((ctx.auth as Record<string, unknown>).dc || '')
  return { token, dc }
}

export default mailchimpConnector
