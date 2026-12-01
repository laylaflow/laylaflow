import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * WhatsApp Business Cloud connector — Meta's native WhatsApp Cloud API,
 * called with a permanent system-user access token and a phone number id
 * stored on the credential (phone_number_id field; api_key holds the token).
 * API: https://developers.facebook.com/docs/whatsapp/cloud-api/reference
 */
const GRAPH = 'https://graph.facebook.com/v21.0'

function phoneNumberId(ctx: ConnectorContext, input: Record<string, unknown>): string {
  return String(input.phone_number_id || (ctx.auth as Record<string, unknown>).phone_number_id || '')
}

function metaError(data: unknown, status: number): string {
  const err = (data as Record<string, unknown> | null)?.error
  const message = typeof err === 'object' && err !== null ? String((err as Record<string, unknown>).message || '') : ''
  return message || `WhatsApp Cloud API error ${status}`
}

const whatsappConnector: ConnectorDefinition = {
  key: 'whatsapp',
  name: 'WhatsApp Business',
  operations: {
    send_text: {
      name: 'Send Text Message',
      description: 'Send a free-form WhatsApp text message from the business phone number. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'WhatsApp Cloud API access token is required' }
        const phoneId = phoneNumberId(ctx, input)
        if (!phoneId) return { data: null, error: 'phone_number_id is required (credential field or input)' }
        const to = String(input.to || '').replace(/[^\d]/g, '')
        if (!to) return { data: null, error: 'to (recipient phone number in international format, digits only) is required' }
        const text = String(input.text || '')
        if (!text) return { data: null, error: 'text is required' }
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/${encodeURIComponent(phoneId)}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text } }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: metaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const sent = (data as Record<string, unknown>).messages as Array<Record<string, unknown>> | undefined
          return { data: { messageId: sent?.[0]?.id ?? null } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WhatsApp send failed' } }
      },
    },
    send_typing: {
      name: 'Send Placeholder (Typing)',
      description: 'WhatsApp Cloud API does not support typing indicators. This sends a placeholder text message (e.g. "Let me check that for you…") that keeps the customer engaged while the AI pipeline runs. The real reply replaces it when the pipeline completes.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'WhatsApp Cloud API access token is required' }
        const phoneId = phoneNumberId(ctx, input)
        if (!phoneId) return { data: null, error: 'phone_number_id is required (credential field or input)' }
        const to = String(input.to || '').replace(/[^\d]/g, '')
        if (!to) return { data: null, error: 'to (recipient phone number in international format, digits only) is required' }
        const text = String(input.text || 'Let me check that for you…')
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/${encodeURIComponent(phoneId)}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text } }),
            signal: ctx.signal ?? AbortSignal.timeout(10000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: metaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const sent = (data as Record<string, unknown>).messages as Array<Record<string, unknown>> | undefined
          return { data: { messageId: sent?.[0]?.id ?? null, placeholder: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WhatsApp send failed' } }
      },
    },
    send_template: {
      name: 'Send Template Message',
      description: 'Send an approved WhatsApp template with variables — required to start a conversation outside the 24-hour service window. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'WhatsApp Cloud API access token is required' }
        const phoneId = phoneNumberId(ctx, input)
        if (!phoneId) return { data: null, error: 'phone_number_id is required (credential field or input)' }
        const to = String(input.to || '').replace(/[^\d]/g, '')
        if (!to) return { data: null, error: 'to (recipient phone number in international format, digits only) is required' }
        const template = String(input.template || '')
        if (!template) return { data: null, error: 'template (approved template name) is required' }
        const bodyParams = Array.isArray(input.body_params) ? (input.body_params as unknown[]).map(String) : []
        const templateMessage: Record<string, unknown> = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'template',
          template: {
            name: template,
            language: { code: String(input.language || 'en') },
            components: bodyParams.length > 0
              ? [{ type: 'body', parameters: bodyParams.map(text => ({ type: 'text', text })) }]
              : undefined,
          },
        }
        if (!(templateMessage.template as Record<string, unknown>).components) delete (templateMessage.template as Record<string, unknown>).components
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/${encodeURIComponent(phoneId)}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(templateMessage),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: metaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const sent = (data as Record<string, unknown>).messages as Array<Record<string, unknown>> | undefined
          return { data: { messageId: sent?.[0]?.id ?? null } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WhatsApp template send failed' } }
      },
    },
    get_phone_numbers: {
      name: 'Get Phone Numbers',
      description: 'List the business phone numbers registered to the WhatsApp Business Account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'WhatsApp Cloud API access token is required' }
        const wabaId = String(input.waba_id || (ctx.auth as Record<string, unknown>).waba_id || '')
        if (!wabaId) return { data: null, error: 'waba_id is required (credential field or input)' }
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: metaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { phoneNumbers: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WhatsApp phone numbers request failed' } }
      },
    },
    list_templates: {
      name: 'List Templates',
      description: 'List message templates approved for the WhatsApp Business Account',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'WhatsApp Cloud API access token is required' }
        const wabaId = String(input.waba_id || (ctx.auth as Record<string, unknown>).waba_id || '')
        if (!wabaId) return { data: null, error: 'waba_id is required (credential field or input)' }
        const limit = String(input.limit || 50)
        try {
          const response = await fetchWithoutRedirects(`${GRAPH}/${encodeURIComponent(wabaId)}/message_templates?limit=${encodeURIComponent(limit)}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: metaError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { templates: (data as Record<string, unknown>).data || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'WhatsApp templates request failed' } }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) return false
    try {
      // /me on the Business Manager graph resolves the token identity.
      const response = await fetchWithoutRedirects(`${GRAPH}/me?fields=id,name`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('whatsapp', probeError); return false }
  },
}

export default whatsappConnector
