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
  // Threading headers, set only when replying. Never allow line breaks, which would inject extra headers.
  const inReplyTo = input.in_reply_to ? gmailSafeHeader(input.in_reply_to, 'in_reply_to') : ''
  const references = input.references ? gmailSafeHeader(input.references, 'references') : ''
  if (typeof input.body !== 'string' || input.body.length === 0) {
    throw new Error('body is required and must be a non-empty string')
  }
  const headers = [
    'To: ' + to.join(', '),
    ...(cc.length ? ['Cc: ' + cc.join(', ')] : []),
    ...(bcc.length ? ['Bcc: ' + bcc.join(', ')] : []),
    'Subject: =?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?=',
    ...(inReplyTo ? ['In-Reply-To: ' + inReplyTo] : []),
    ...(references ? ['References: ' + references] : []),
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
      body: JSON.stringify({ raw, ...(typeof input.thread_id === 'string' && GMAIL_ID.test(input.thread_id) ? { threadId: input.thread_id } : {}) }),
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


const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me'
const GMAIL_ID = /^[A-Za-z0-9_-]{6,64}$/
const GMAIL_LABEL_ID = /^[A-Za-z0-9_-]{1,100}$/
const MAX_LABELS_PER_CALL = 20
const MAX_BODY_CHARS = 20_000

type GmailResult = { ok: true; data: Record<string, unknown> } | { ok: false; response: ConnectorResponse }

/** One Gmail API call with a bounded body and a readable provider error. */
async function gmailCall(ctx: ConnectorContext, path: string, init: { method: string; body?: unknown } = { method: 'GET' }): Promise<GmailResult> {
  const token = ctx.auth.accessToken
  if (!token) return { ok: false, response: { data: null, error: 'Gmail OAuth2 access token is required', code: 'MISSING_CREDENTIALS', retryable: false } }
  try {
    const response = await fetchWithoutRedirects(`${GMAIL_API}${path}`, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const raw = await readBoundedJson(response).catch(() => ({})) as unknown
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    if (!response.ok) {
      const err = data.error && typeof data.error === 'object' ? data.error as Record<string, unknown> : {}
      const detail = typeof err.message === 'string' && err.message ? `: ${err.message}` : ''
      return { ok: false, response: { data: null, error: `Gmail API error ${response.status}${detail}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) } }
    }
    return { ok: true, data }
  } catch (err) {
    return { ok: false, response: { data: null, error: err instanceof Error ? err.message : 'Gmail request failed' } }
  }
}

const headerOf = (payload: unknown, name: string): string => {
  const headers = payload && typeof payload === 'object' && Array.isArray((payload as { headers?: unknown }).headers) ? (payload as { headers: Array<Record<string, unknown>> }).headers : []
  const found = headers.find(h => typeof h?.name === 'string' && h.name.toLowerCase() === name.toLowerCase())
  return found && typeof found.value === 'string' ? found.value : ''
}

/** Plain email addresses found in an address header such as `Ada <ada@example.com>, bob@example.com`. */
export function extractEmailAddresses(value: string): string[] {
  const found = value.match(/[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/g) ?? []
  return [...new Set(found.map(a => a.toLowerCase()))]
}

const decodeBase64Url = (data: string): string => Buffer.from(data, 'base64url').toString('utf8')

interface BodyScan { plain: string; html: string; attachments: Array<{ filename: string; mimeType: string; size: number; attachmentId: string }> }

function scanParts(part: unknown, out: BodyScan, depth = 0): void {
  if (!part || typeof part !== 'object' || depth > 12) return
  const p = part as Record<string, unknown>
  const mime = typeof p.mimeType === 'string' ? p.mimeType : ''
  const body = p.body && typeof p.body === 'object' ? p.body as Record<string, unknown> : {}
  const filename = typeof p.filename === 'string' ? p.filename : ''
  if (filename && typeof body.attachmentId === 'string') {
    out.attachments.push({ filename, mimeType: mime, size: typeof body.size === 'number' ? body.size : 0, attachmentId: body.attachmentId })
  } else if (typeof body.data === 'string' && out.plain.length < MAX_BODY_CHARS * 2) {
    if (mime === 'text/plain') out.plain += decodeBase64Url(body.data)
    else if (mime === 'text/html') out.html += decodeBase64Url(body.data)
  }
  if (Array.isArray(p.parts)) for (const child of p.parts) scanParts(child, out, depth + 1)
}

const stripHtml = (html: string): string => html
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim()

/** The readable parts of a full-format Gmail message. Exported for tests. */
export function mapGmailMessage(message: Record<string, unknown>): Record<string, unknown> {
  const payload = message.payload
  const scan: BodyScan = { plain: '', html: '', attachments: [] }
  scanParts(payload, scan)
  const text = (scan.plain.trim() ? scan.plain : stripHtml(scan.html)).trim()
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: Array.isArray(message.labelIds) ? message.labelIds : [],
    snippet: message.snippet,
    from: headerOf(payload, 'From'),
    to: headerOf(payload, 'To'),
    cc: headerOf(payload, 'Cc'),
    replyTo: headerOf(payload, 'Reply-To'),
    subject: headerOf(payload, 'Subject'),
    date: headerOf(payload, 'Date'),
    messageIdHeader: headerOf(payload, 'Message-ID') || headerOf(payload, 'Message-Id'),
    text: text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS) + '…(truncated)' : text,
    truncated: text.length > MAX_BODY_CHARS,
    attachments: scan.attachments,
    hasAttachments: scan.attachments.length > 0,
  }
}

const invalid = (error: string): ConnectorResponse => ({ data: null, error, code: 'INVALID_INPUT', retryable: false })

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
    get_message: {
      name: 'Get Message',
      description: 'Read one email in full: headers, plain-text body and attachment names (attachment contents are not downloaded)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const id = typeof input.message_id === 'string' ? input.message_id.trim() : ''
        if (!GMAIL_ID.test(id)) return invalid('message_id is required')
        const r = await gmailCall(ctx, `/messages/${encodeURIComponent(id)}?format=full`)
        if (!r.ok) return r.response
        return { data: mapGmailMessage(r.data) }
      },
    },
    reply_to_message: {
      name: 'Reply to Message',
      description: 'Reply in the same thread to an email, optionally to everyone on it. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const id = typeof input.message_id === 'string' ? input.message_id.trim() : ''
        if (!GMAIL_ID.test(id)) return invalid('message_id is required')
        if (typeof input.body !== 'string' || input.body.length === 0) return invalid('body is required and must be a non-empty string')
        const original = await gmailCall(ctx, `/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Reply-To&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References`)
        if (!original.ok) return original.response
        const payload = original.data.payload
        const messageIdHeader = headerOf(payload, 'Message-ID') || headerOf(payload, 'Message-Id')
        const threadId = typeof original.data.threadId === 'string' ? original.data.threadId : ''
        const primary = extractEmailAddresses(headerOf(payload, 'Reply-To') || headerOf(payload, 'From'))
        if (primary.length === 0) return invalid('The original message has no sender address to reply to')
        let to = primary
        let cc: string[] = []
        if (input.reply_all === true) {
          const me = await gmailCall(ctx, '/profile')
          if (!me.ok) return me.response
          const self = typeof me.data.emailAddress === 'string' ? me.data.emailAddress.toLowerCase() : ''
          const everyone = extractEmailAddresses([headerOf(payload, 'To'), headerOf(payload, 'Cc')].filter(Boolean).join(', ')).filter(a => a !== self && !primary.includes(a))
          cc = everyone
          to = primary.filter(a => a !== self)
          if (to.length === 0) to = primary
        }
        const original_subject = headerOf(payload, 'Subject').replace(/[\r\n]+/g, ' ').trim()
        const subject = /^re:/i.test(original_subject) ? original_subject : `Re: ${original_subject || '(no subject)'}`
        const priorRefs = headerOf(payload, 'References').replace(/[\r\n]+/g, ' ').trim()
        const reply: Record<string, unknown> = {
          to, subject, body: input.body, thread_id: threadId,
          ...(cc.length ? { cc } : {}),
          ...(input.bcc ? { bcc: input.bcc } : {}),
          ...(messageIdHeader ? { in_reply_to: messageIdHeader.replace(/[\r\n]+/g, ' ').trim(), references: [priorRefs, messageIdHeader].filter(Boolean).join(' ').replace(/[\r\n]+/g, ' ').trim() } : {}),
        }
        return sendGmailMessage(ctx, reply)
      },
    },
    create_draft: {
      name: 'Create Draft',
      description: 'Save an email as a draft in Gmail without sending it',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        let raw: string
        try {
          raw = buildGmailRawMessage(input)
        } catch (error) {
          return invalid(error instanceof Error ? error.message : 'Invalid email input')
        }
        const message: Record<string, unknown> = { raw }
        if (typeof input.thread_id === 'string' && GMAIL_ID.test(input.thread_id)) message.threadId = input.thread_id
        const r = await gmailCall(ctx, '/drafts', { method: 'POST', body: { message } })
        if (!r.ok) return r.response
        const m = r.data.message && typeof r.data.message === 'object' ? r.data.message as Record<string, unknown> : {}
        return { data: { draftId: r.data.id ?? null, messageId: m.id ?? null, threadId: m.threadId ?? null, created: true } }
      },
    },
    modify_labels: {
      name: 'Modify Labels',
      description: 'Add or remove labels on an email, for example remove UNREAD to mark it read or add a label to file it. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const id = typeof input.message_id === 'string' ? input.message_id.trim() : ''
        if (!GMAIL_ID.test(id)) return invalid('message_id is required')
        const lists: Record<string, string[]> = {}
        for (const key of ['add_label_ids', 'remove_label_ids'] as const) {
          const value = input[key] === undefined || input[key] === '' || input[key] === null ? [] : input[key]
          const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : null
          if (!list) return invalid(`${key} must be a list of label IDs`)
          const ids = list.map(v => String(v).trim()).filter(Boolean)
          if (ids.length > MAX_LABELS_PER_CALL || !ids.every(l => GMAIL_LABEL_ID.test(l))) return invalid(`${key} must be at most ${MAX_LABELS_PER_CALL} label IDs (letters, digits, - and _)`)
          lists[key] = ids
        }
        if (lists.add_label_ids.length === 0 && lists.remove_label_ids.length === 0) return invalid('Give at least one label to add or remove')
        const r = await gmailCall(ctx, `/messages/${encodeURIComponent(id)}/modify`, { method: 'POST', body: { addLabelIds: lists.add_label_ids, removeLabelIds: lists.remove_label_ids } })
        if (!r.ok) return r.response
        return { data: { messageId: r.data.id ?? id, threadId: r.data.threadId ?? null, labelIds: Array.isArray(r.data.labelIds) ? r.data.labelIds : [], modified: true } }
      },
    },
    list_labels: {
      name: 'List Labels',
      description: 'List the mailbox labels and their IDs',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const r = await gmailCall(ctx, '/labels')
        if (!r.ok) return r.response
        const labels = (Array.isArray(r.data.labels) ? r.data.labels as Array<Record<string, unknown>> : []).map(l => ({ id: l.id, name: l.name, type: l.type }))
        return { data: { labels, count: labels.length } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    return testGmailConnection(ctx)
  },
}

export default gmailExtraConnector
