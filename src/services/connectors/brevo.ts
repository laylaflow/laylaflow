import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Brevo (formerly Sendinblue) connector — uses an API key in the
 * `api-key` header (or `master-key` for account-level).
 * API: https://developers.brevo.com/reference
 */
const BREVO_BASE = 'https://api.brevo.com/v3'

const brevoConnector: ConnectorDefinition = {
  key: 'brevo',
  name: 'Brevo',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List Brevo contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Brevo API key is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`${BREVO_BASE}/contacts?limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { 'api-key': apiKey, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.message; const errMsg = typeof err === 'string' ? err : `Brevo API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).contacts || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Brevo request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a Brevo contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Brevo API key is required' }
        const email = String(input.email || '')
        if (!email) return { data: null, error: 'email is required' }
        const body: Record<string, unknown> = { email }
        if (input.attributes && typeof input.attributes === 'object') body.attributes = input.attributes
        if (input.list_ids && Array.isArray(input.list_ids)) body.listIds = input.list_ids
        if (input.update_enabled !== undefined) body.updateEnabled = Boolean(input.update_enabled)
        try {
          const response = await fetchWithoutRedirects(`${BREVO_BASE}/contacts`, {
            method: 'POST',
            headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.message; const errMsg = typeof err === 'string' ? err : `Brevo API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, contact: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Brevo request failed' } }
      },
    },
    list_lists: {
      name: 'List Lists',
      description: 'List Brevo contact lists',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Brevo API key is required' }
        const limit = clampPageSize(Number(input.limit || 10), { fallback: 10, max: 50 })
        try {
          const response = await fetchWithoutRedirects(`${BREVO_BASE}/contacts/lists?limit=${limit}&offset=0`, {
            method: 'GET',
            headers: { 'api-key': apiKey, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Brevo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { lists: (data as Record<string, unknown>).lists || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Brevo request failed' } }
      },
    },
    send_email: {
      name: 'Send Email',
      description: 'Send a transactional email via Brevo SMTP. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Brevo API key is required' }
        const to = input.to
        if (!to) return { data: null, error: 'to is required (email or array of {email, name})' }
        const sender = input.sender
        if (!sender || typeof sender !== 'object') return { data: null, error: 'sender is required ({email, name})' }
        const senderEmail = (sender as Record<string, unknown>).email
        if (!senderEmail || (typeof senderEmail === 'string' && !senderEmail.trim())) {
          return { data: null, error: 'sender.email is required (set it on the input, or pick a verified sender on the credential)' }
        }
        const subject = String(input.subject || '')
        if (!subject) return { data: null, error: 'subject is required' }
        const body: Record<string, unknown> = { sender, to: to, subject, ...(input.html_content ? { htmlContent: String(input.html_content) } : { htmlContent: `<html><body>${String(input.text || '')}</body></html>` }) }
        try {
          const response = await fetchWithoutRedirects(`${BREVO_BASE}/smtp/email`, {
            method: 'POST',
            headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const err = (data as Record<string, unknown>)?.message; const errMsg = typeof err === 'string' ? err : `Brevo API error ${response.status}`
            return { data, error: errMsg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).messageId, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Brevo request failed' } }
      },
    },
    send_sms: {
      name: 'Send SMS',
      description: 'Send a transactional SMS via Brevo. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Brevo API key is required' }
        const recipient = String(input.recipient || '')
        if (!recipient) return { data: null, error: 'recipient is required' }
        const sender = String(input.sender || '')
        if (!sender) return { data: null, error: 'sender is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        try {
          const response = await fetchWithoutRedirects(`${BREVO_BASE}/transactionalSMS/sms`, {
            method: 'POST',
            headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ recipient, sender, content }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Brevo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Brevo request failed' } }
      },
    },
    add_contact_to_list: {
      name: 'Add Contact to List',
      description: 'Add a contact to one or more lists. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || '')
        if (!apiKey) return { data: null, error: 'Brevo API key is required' }
        const emails = input.emails
        if (!Array.isArray(emails) || emails.length === 0) return { data: null, error: 'emails array is required' }
        const listId = Number(input.list_id)
        if (!Number.isFinite(listId) || listId <= 0) return { data: null, error: 'list_id is required (number)' }
        try {
          const response = await fetchWithoutRedirects(`${BREVO_BASE}/contacts/lists/${listId}/contacts/add`, {
            method: 'POST',
            headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ emails }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Brevo API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { list_id: listId, added: emails.length } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Brevo request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) return false
    try {
      const response = await fetchWithoutRedirects(`${BREVO_BASE}/account`, {
        headers: { 'api-key': apiKey, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('brevo', probeError); return false }
  },
}

export default brevoConnector
