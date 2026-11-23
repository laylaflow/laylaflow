import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * SendGrid connector — uses API Key auth.
 * Mail Send API: https://docs.sendgrid.com/api-reference/mail-send/mail-send
 */
const sendgridConnector: ConnectorDefinition = {
  key: 'sendgrid',
  name: 'SendGrid',
  operations: {
    send_email: {
      name: 'Send Email',
      description: 'Send an email via SendGrid. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'SendGrid API key is required' }

        const { to, from, subject, html, text, cc, bcc, reply_to, template_id, dynamic_template_data } = input
        if (!to || !from || !subject) return { data: null, error: 'to, from, and subject are required' }

        const personalizations: Record<string, unknown>[] = [{
          to: Array.isArray(to) ? (to as string[]).map(e => ({ email: e })) : [{ email: String(to) }],
        }]
        if (cc) {
          personalizations[0].cc = Array.isArray(cc) ? (cc as string[]).map(e => ({ email: e })) : [{ email: String(cc) }]
        }
        if (bcc) {
          personalizations[0].bcc = Array.isArray(bcc) ? (bcc as string[]).map(e => ({ email: e })) : [{ email: String(bcc) }]
        }
        if (dynamic_template_data) {
          personalizations[0].dynamic_template_data = dynamic_template_data
        }

        const body: Record<string, unknown> = {
          from: Array.isArray(from) ? from[0] : { email: String(from) },
          subject: String(subject),
          personalizations,
        }
        if (html) body.content = [{ type: 'text/html', value: String(html) }]
        if (text && !html) body.content = [{ type: 'text/plain', value: String(text) }]
        if (text && html) {
          body.content = [
            { type: 'text/plain', value: String(text) },
            { type: 'text/html', value: String(html) },
          ]
        }
        if (reply_to) body.reply_to = { email: String(reply_to) }
        if (template_id) body.template_id = String(template_id)

        try {
          const response = await fetchWithoutRedirects('https://api.sendgrid.com/v3/mail/send', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })

          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({})) as Record<string, unknown>
            const errors = Array.isArray(data.errors) ? (data.errors as Array<Record<string, unknown>>).map(e => e.message).join('; ') : response.statusText
            return { data: null, error: errors || `SendGrid API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }

          const messageId = response.headers.get('x-message-id')
          return { data: { messageId, sent: true } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'SendGrid request failed' }
        }
      },
    },
    add_contact: {
      name: 'Add Contact',
      description: 'Add a contact to SendGrid marketing contacts. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.apiKey
        if (!token) return { data: null, error: 'SendGrid API key is required' }

        const { email, first_name, last_name, list_ids } = input
        if (!email) return { data: null, error: 'email is required' }

        const contact: Record<string, unknown> = { email: String(email) }
        if (first_name) contact.first_name = String(first_name)
        if (last_name) contact.last_name = String(last_name)

        const body: Record<string, unknown> = { contacts: [contact] }
        if (list_ids && Array.isArray(list_ids)) body.list_ids = list_ids

        try {
          const response = await fetchWithoutRedirects('https://api.sendgrid.com/v3/marketing/contacts', {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({})) as Record<string, unknown>
            const errors = Array.isArray(data.errors) ? (data.errors as Array<Record<string, unknown>>).map(e => e.message).join('; ') : response.statusText
            return { data: null, error: errors || `SendGrid API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { added: true, email: String(email) } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'SendGrid request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.apiKey) return false
    try {
      const response = await fetchWithoutRedirects('https://api.sendgrid.com/v3/user/account', {
        headers: { Authorization: `Bearer ${ctx.auth.apiKey}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('sendgrid', probeError)
      return false
    }
  },
}

export default sendgridConnector
