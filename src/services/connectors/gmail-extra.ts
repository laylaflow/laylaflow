import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

type GmailFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

function gmailRecipients(value: unknown, field: string): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const result = values.map(item => String(item).trim()).filter(Boolean)
  if (!result.length) throw new Error(field + ' must contain at least one email address')
  for (const address of result) {
    if (/[\r\n\x00-\x1f\x7f]/.test(address) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) {
      throw new Error(field + ' contains an invalid email address')
    }
  }
  return result
}

function gmailSafeHeader(value: unknown, field: string): string {
  const header = String(value ?? '').trim()
  if (!header || /[\r\n\x00-\x1f\x7f]/.test(header)) {
    throw new Error(field + ' is required and must not contain line breaks')
  }
  return header
}

function gmailBase64Lines(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64').replace(/.{1,76}/g, chunk => chunk + '\r\n').trimEnd()
}

/** Build a UTF-8 MIME message and Gmail API base64url payload. */
export function buildGmailRawMessage(input: Record<string, unknown>): string {
  const to = gmailRecipients(input.to, 'to')
  const cc = input.cc === undefined || input.cc === null || input.cc === '' ? [] : gmailRecipients(input.cc, 'cc')
  const bcc = input.bcc === undefined || input.bcc === null || input.bcc === '' ? [] : gmailRecipients(input.bcc, 'bcc')
  const subject = gmailSafeHeader(input.subject, 'subject')
  if (typeof input.body !== 'string' || input.body.length === 0) {
    throw new Error('body is required and must be a non-empty string')
  }
  const headers = [
    'To: ' + to.join(', '),
    ...(cc.length ? ['Cc: ' + cc.join(', ')] : []),
    ...(bcc.length ? ['Bcc: ' + bcc.join(', ')] : []),
    'Subject: =?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?=',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ]
  const mime = headers.join('\r\n') + '\r\n\r\n' + gmailBase64Lines(input.body)
  return Buffer.from(mime, 'utf8').toString('base64url')
}

export async function testGmailConnection(
  ctx: ConnectorContext,
  fetcher: GmailFetch = fetchWithoutRedirects,
): Promise<boolean> {
  if (!ctx.auth.accessToken) return false
  try {
    const response = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + ctx.auth.accessToken },
      signal: ctx.signal ?? AbortSignal.timeout(10000),
    })
    return response.ok
  } catch (probeError) {
    recordProbeFailure('gmail', probeError)
    return false
  }
}

export async function sendGmailMessage(
  ctx: ConnectorContext,
  input: Record<string, unknown>,
  fetcher: GmailFetch = fetchWithoutRedirects,
): Promise<ConnectorResponse> {
  const token = ctx.auth.accessToken
  if (!token) return { data: null, error: 'Gmail OAuth2 access token is required', code: 'MISSING_CREDENTIALS', retryable: false }

  let raw: string
  try {
    raw = buildGmailRawMessage(input)
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : 'Invalid email input', code: 'INVALID_INPUT', retryable: false }
  }

  try {
    const response = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const data = await readBoundedJson(response).catch(() => ({})) as Record<string, unknown>
    if (!response.ok) {
      // Sending is non-idempotent: avoid automatic retries when provider acceptance is uncertain.
      return { data: null, error: 'Gmail API error ' + response.status, code: 'GMAIL_API_ERROR', retryable: response.status === 429, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    return {
      data: {
        messageId: typeof data.id === 'string' ? data.id : null,
        threadId: typeof data.threadId === 'string' ? data.threadId : null,
        labelIds: Array.isArray(data.labelIds) ? data.labelIds : [],
        sent: true,
      },
    }
  } catch {
    return {
      data: null,
      error: 'Gmail send outcome is unknown; reconcile before attempting another send',
      code: 'GMAIL_SEND_OUTCOME_UNKNOWN',
      retryable: false,
    }
  }
}

/** Gmail operations backed by the Gmail API. */
const gmailExtraConnector: ConnectorDefinition = {
  key: 'gmail',
  name: 'Gmail',
  operations: {
    send_email: {
      name: 'Send Email',
      description: 'Send an email through Gmail. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        return sendGmailMessage(ctx, input)
      },
    },
    read_emails: {
      name: 'Read Emails',
      description: 'Read emails from Gmail inbox',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Gmail OAuth2 access token is required' }

        const { query = '', max_results = 10, label_ids } = input
        const params = new URLSearchParams({ maxResults: String(clampPageSize(max_results, { fallback: 10, max: 500 })) })
        if (query) params.set('q', String(query))
        if (label_ids) {
          const ids = Array.isArray(label_ids) ? label_ids : [label_ids]
          ids.forEach(id => params.append('labelIds', String(id)))
        }

        try {
          const response = await fetchWithoutRedirects(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            },
          )
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!response.ok) {
            return { data, error: `Gmail API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }

          const messages = ((data.messages || []) as unknown[]) as Array<Record<string, unknown>>
          if (messages.length === 0) {
            return { data: { emails: [], count: 0 } }
          }

          // Fetch full details for each message (in parallel, max 5 at a time)
          const emails: Array<Record<string, unknown>> = []
          for (let i = 0; i < messages.length; i += 5) {
            const batch = messages.slice(i, i + 5)
            const results = await Promise.allSettled(
              batch.map(async (msg) => {
                const detail = await fetchWithoutRedirects(
                  `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
                  { headers: { Authorization: `Bearer ${token}` }, signal: ctx.signal ?? AbortSignal.timeout(15000) },
                )
                return readBoundedJson(detail)
              }),
            )
            for (const result of results) {
              if (result.status === 'fulfilled' && result.value) {
                const m = result.value
                const payload = m.payload as Record<string, unknown> | undefined
                const hdrs = (payload?.headers || []) as Array<Record<string, unknown>>
                const getHeader = (name: string) => (hdrs.find((h: Record<string, unknown>) => h.name === name)?.value as string) || ''
                emails.push({
                  id: m.id,
                  threadId: m.threadId,
                  snippet: m.snippet,
                  from: getHeader('From'),
                  to: getHeader('To'),
                  subject: getHeader('Subject'),
                  date: getHeader('Date'),
                  labelIds: m.labelIds,
                })
              }
            }
          }

          return { data: { emails, count: emails.length, nextPageToken: (data as Record<string, unknown>).nextPageToken } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Gmail read failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    return testGmailConnection(ctx)
  },
}

export default gmailExtraConnector
