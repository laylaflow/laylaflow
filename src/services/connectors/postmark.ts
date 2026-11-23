import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Postmark connector — uses a server token (X-Postmark-Server-Token header).
 * API: https://postmarkapp.com/developer
 */
const POSTMARK_BASE = 'https://api.postmarkapp.com'

const postmarkConnector: ConnectorDefinition = {
  key: 'postmark',
  name: 'Postmark',
  operations: {
    send_email: {
      name: 'Send Email',
      description: 'Send a transactional email via Postmark. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Postmark server token is required' }
        const from = String(input.from || '')
        if (!from) return { data: null, error: 'from is required' }
        const to = String(input.to || '')
        if (!to) return { data: null, error: 'to is required' }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const body: Record<string, unknown> = { From: from, To: to, Subject: subject }
        if (input.html_body) body.HtmlBody = String(input.html_body)
        else if (input.text_body) body.TextBody = String(input.text_body)
        else return { data: null, error: 'html_body or text_body is required' }
        if (input.cc) body.Cc = String(input.cc)
        if (input.bcc) body.Bcc = String(input.bcc)
        if (input.reply_to) body.ReplyTo = String(input.reply_to)
        if (input.tag) body.Tag = String(input.tag)
        if (input.message_stream) body.MessageStream = String(input.message_stream)
        if (input.metadata && typeof input.metadata === 'object') body.Metadata = input.metadata
        try {
          const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/email`, {
            method: 'POST',
            headers: { 'X-Postmark-Server-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.Message === 'string' ? String((data as Record<string, unknown>).Message) : `Postmark API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { messageId: (data as Record<string, unknown>).MessageID, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Postmark request failed' } }
      },
    },
    send_email_with_template: {
      name: 'Send Email with Template',
      description: 'Send a transactional email using a Postmark template. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Postmark server token is required' }
        const from = String(input.from || '')
        if (!from) return { data: null, error: 'from is required' }
        const to = String(input.to || '')
        if (!to) return { data: null, error: 'to is required' }
        const templateId = input.template_id
        if (templateId === undefined || templateId === null || templateId === '') return { data: null, error: 'template_id is required (numeric Postmark template id or alias string)' }
        const templateModel = input.template_model && typeof input.template_model === 'object' ? input.template_model : {}
        const body: Record<string, unknown> = {
          From: from, To: to,
          TemplateId: typeof templateId === 'number' ? templateId : undefined,
          TemplateAlias: typeof templateId === 'string' ? templateId : undefined,
          TemplateModel: templateModel,
        }
        if (input.message_stream) body.MessageStream = String(input.message_stream)
        try {
          const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/email/withTemplate`, {
            method: 'POST',
            headers: { 'X-Postmark-Server-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.Message === 'string' ? String((data as Record<string, unknown>).Message) : `Postmark API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { messageId: (data as Record<string, unknown>).MessageID, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Postmark request failed' } }
      },
    },
    list_templates: {
      name: 'List Templates',
      description: 'List Postmark templates',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Postmark server token is required' }
        const count = clampPageSize(Number(input.count || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/templates?count=${count}&offset=0`, {
            method: 'GET',
            headers: { 'X-Postmark-Server-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.Message === 'string' ? String((data as Record<string, unknown>).Message) : `Postmark API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { templates: (data as Record<string, unknown>).Templates || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Postmark request failed' } }
      },
    },
    list_bounces: {
      name: 'List Bounces',
      description: 'List Postmark bounces',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Postmark server token is required' }
        const count = clampPageSize(Number(input.count || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/bounces?count=${count}&offset=0`, {
            method: 'GET',
            headers: { 'X-Postmark-Server-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.Message === 'string' ? String((data as Record<string, unknown>).Message) : `Postmark API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { bounces: (data as Record<string, unknown>).Bounces || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Postmark request failed' } }
      },
    },
    list_servers: {
      name: 'List Servers',
      description: 'List Postmark servers',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
        if (!token) return { data: null, error: 'Postmark server token is required' }
        const count = clampPageSize(Number(input.count || 50), { fallback: 50, max: 500 })
        try {
          const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/servers?count=${count}&offset=0`, {
            method: 'GET',
            headers: { 'X-Postmark-Server-Token': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const errMsg = typeof (data as Record<string, unknown>)?.Message === 'string' ? String((data as Record<string, unknown>).Message) : `Postmark API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { servers: (data as Record<string, unknown>).Servers || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Postmark request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${POSTMARK_BASE}/server`, {
        headers: { 'X-Postmark-Server-Token': token, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('postmark', probeError); return false }
  },
}

export default postmarkConnector
