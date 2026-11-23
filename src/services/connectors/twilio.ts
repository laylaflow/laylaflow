import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * Twilio connector — uses Account SID + Auth Token (api_key auth type).
 * API: https://www.twilio.com/docs/usage/api
 */
const twilioConnector: ConnectorDefinition = {
  key: 'twilio',
  name: 'Twilio',
  operations: {
    send_sms: {
      name: 'Send SMS',
      description: 'Send an SMS message. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        let { username, password } = ctx.auth
        if ((!username || !password) && ctx.auth.apiKey) {
          const raw = String(ctx.auth.apiKey)
          const separator = raw.indexOf(':')
          if (separator > 0) { username = raw.slice(0, separator); password = raw.slice(separator + 1) }
        }
        if (!username || !password) {
          return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        }

        const { to, from, body: messageBody, media_url } = input
        if (!to || !from || !messageBody) {
          return { data: null, error: 'to, from, and body are required' }
        }

        const url = `https://api.twilio.com/2010-04-01/Accounts/${username}/Messages.json`
        const formBody = new URLSearchParams({
          To: String(to),
          From: String(from),
          Body: String(messageBody),
        })
        if (media_url) {
          const urls = Array.isArray(media_url) ? media_url : [media_url]
          for (const u of urls) {
            formBody.append('MediaUrl', String(u))
          }
        }

        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: {
              Authorization: `Basic ${btoa(`${username}:${password}`)}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: formBody.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Twilio API error ${response.status}`, code: String((data as Record<string, unknown>)?.code || ''), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { messageSid: data.sid, status: data.status, dateCreated: data.date_created } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' }
        }
      },
    },
    send_whatsapp: {
      name: 'Send WhatsApp message',
      description: 'Send a WhatsApp message via the Twilio WhatsApp Business API. The To and From numbers must use the whatsapp: prefix (the operation adds it if you pass a bare E.164 number). Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        let { username, password } = ctx.auth
        if ((!username || !password) && ctx.auth.apiKey) {
          const raw = String(ctx.auth.apiKey)
          const separator = raw.indexOf(':')
          if (separator > 0) { username = raw.slice(0, separator); password = raw.slice(separator + 1) }
        }
        if (!username || !password) {
          return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        }

        const { to, from, body: messageBody, media_url } = input
        if (!to || !from || !messageBody) {
          return { data: null, error: 'to, from, and body are required' }
        }

        // The Twilio WhatsApp API uses the same /Messages.json endpoint as SMS,
        // but To and From must be prefixed with "whatsapp:". Templates pass bare
        // E.164 numbers; we normalise here so the operation is forgiving.
        const normaliseWhatsapp = (value: unknown) => {
          const s = String(value).trim()
          return s.startsWith('whatsapp:') ? s : `whatsapp:${s}`
        }
        const url = `https://api.twilio.com/2010-04-01/Accounts/${username}/Messages.json`
        const formBody = new URLSearchParams({
          To: normaliseWhatsapp(to),
          From: normaliseWhatsapp(from),
          Body: String(messageBody),
        })
        if (media_url) {
          const urls = Array.isArray(media_url) ? media_url : [media_url]
          for (const u of urls) {
            formBody.append('MediaUrl', String(u))
          }
        }

        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: {
              Authorization: `Basic ${btoa(`${username}:${password}`)}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: formBody.toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Twilio WhatsApp API error ${response.status}`, code: String((data as Record<string, unknown>)?.code || ''), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { messageSid: data.sid, status: data.status, dateCreated: data.date_created } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio WhatsApp request failed' }
        }
      },
    },
    get_message: {
      name: 'Get Message',
      description: 'Get message details by SID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        let { username, password } = ctx.auth
        if ((!username || !password) && ctx.auth.apiKey) { const raw=String(ctx.auth.apiKey); const separator=raw.indexOf(':'); if(separator>0){username=raw.slice(0,separator); password=raw.slice(separator+1)} }
        if (!username || !password) { return { data: null, error: 'Twilio credentials are required' } }

        const { message_sid } = input
        if (!message_sid) return { data: null, error: 'message_sid is required' }

        try {
          const response = await fetchWithoutRedirects(
            `https://api.twilio.com/2010-04-01/Accounts/${username}/Messages/${message_sid}.json`,
            {
              method: 'GET',
              headers: { Authorization: `Basic ${btoa(`${username}:${password}`)}` },
              signal: ctx.signal ?? AbortSignal.timeout(15000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Twilio API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' }
        }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List recent messages',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        let { username, password } = ctx.auth
        // Match send_sms/get_message: the credential form also supports a
        // single API-key value in "Account SID:Auth Token" format.
        if ((!username || !password) && ctx.auth.apiKey) {
          const raw = String(ctx.auth.apiKey)
          const separator = raw.indexOf(':')
          if (separator > 0) {
            username = raw.slice(0, separator)
            password = raw.slice(separator + 1)
          }
        }
        if (!username || !password) {
          return { data: null, error: 'Twilio Account SID and Auth Token are required' }
        }

        const { to, from, limit = 20 } = input
        const params = new URLSearchParams({ PageSize: String(clampPageSize(limit, { fallback: 20, max: 100 })) })
        if (to) params.set('To', String(to))
        if (from) params.set('From', String(from))

        try {
          const response = await fetchWithoutRedirects(
            `https://api.twilio.com/2010-04-01/Accounts/${username}/Messages.json?${params.toString()}`,
            {
              method: 'GET',
              headers: { Authorization: `Basic ${btoa(`${username}:${password}`)}` },
              signal: ctx.signal ?? AbortSignal.timeout(15000),
            },
          )
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Twilio API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { messages: data.messages || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Twilio request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    let { username, password } = ctx.auth
    if ((!username || !password) && ctx.auth.apiKey) { const raw=String(ctx.auth.apiKey); const separator=raw.indexOf(':'); if(separator>0){username=raw.slice(0,separator); password=raw.slice(separator+1)} }
    if (!username || !password) return false
    try {
      const response = await fetchWithoutRedirects(
        `https://api.twilio.com/2010-04-01/Accounts/${username}.json`,
        {
          headers: { Authorization: `Basic ${btoa(`${username}:${password}`)}` },
          signal: ctx.signal ?? AbortSignal.timeout(10000),
        },
      )
      return response.ok
    } catch (probeError) {
      recordProbeFailure('twilio', probeError)
      return false
    }
  },
}

export default twilioConnector
