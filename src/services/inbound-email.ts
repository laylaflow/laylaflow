// ===== Inbound email → workflow =====
//
// Resend receives mail for the organization's inbound domain and posts an `email.received`
// notice (metadata only) to /api/webhooks/email/resend. The notice is verified (Svix signature),
// the body is fetched with the platform Resend key, and the email is handed to the workflow's own
// webhook trigger, so plan limits, deduplication and run history are exactly those of any webhook.
//
// A workflow's address is <webhook path>-<tag>@<inbound domain>. The tag is an HMAC of the webhook id
// under a server secret, so the address cannot be guessed from the path.

import crypto from 'node:crypto'

const SVIX_TOLERANCE_MS = 5 * 60 * 1000

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** Verify a Svix-style signature (the scheme Resend uses): HMAC-SHA256 over `${id}.${timestamp}.${body}`. */
export function verifySvixSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  nowMs = Date.now(),
): boolean {
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false
  if (!/^\d{1,12}$/.test(headers.timestamp)) return false
  if (Math.abs(nowMs - Number(headers.timestamp) * 1000) > SVIX_TOLERANCE_MS) return false
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64')
  if (key.length === 0) return false
  const expected = crypto.createHmac('sha256', key).update(`${headers.id}.${headers.timestamp}.${body}`).digest()
  return headers.signature.split(' ').some(part => {
    const [version, value] = part.split(',')
    if (version !== 'v1' || !value) return false
    try { return safeEqual(Buffer.from(value, 'base64'), expected) } catch { return false }
  })
}

const PATH_CHARS = /^[a-z0-9][a-z0-9_.-]{0,80}$/

export function addressTag(serverSecret: string, webhookId: string): string {
  return crypto.createHmac('sha256', serverSecret).update(`inbound-email:${webhookId}`).digest('hex').slice(0, 16)
}

/** The address a workflow's webhook receives email at, or null when the path cannot be used in an address. */
export function emailAddressFor(webhook: { id: string; path: string }, domain: string, serverSecret: string): string | null {
  const path = webhook.path.toLowerCase()
  if (!domain || !serverSecret || !PATH_CHARS.test(path)) return null
  return `${path}-${addressTag(serverSecret, webhook.id)}@${domain.toLowerCase()}`
}

/** Split a recipient into the webhook path and the tag it must carry. Null when it is not one of ours. */
export function parseRecipient(address: string, domain: string): { path: string; tag: string } | null {
  const bare = /<([^>]+)>\s*$/.exec(address)?.[1] ?? address
  const match = /^([^@<>\s]+)@([^@<>\s]+)$/.exec(bare.trim().toLowerCase())
  if (!match || match[2] !== domain.toLowerCase()) return null
  const local = match[1]
  const cut = local.lastIndexOf('-')
  if (cut <= 0) return null
  const path = local.slice(0, cut)
  const tag = local.slice(cut + 1)
  return PATH_CHARS.test(path) && /^[a-f0-9]{16}$/.test(tag) ? { path, tag } : null
}

export function tagMatches(serverSecret: string, webhookId: string, tag: string): boolean {
  return safeEqual(Buffer.from(addressTag(serverSecret, webhookId)), Buffer.from(tag))
}

export interface ReceivedNotice { emailId: string; to: string[]; from: string; subject: string }

export function parseReceivedNotice(rawBody: string): ReceivedNotice | null {
  try {
    const payload = JSON.parse(rawBody) as Record<string, unknown>
    if (payload.type !== 'email.received') return null
    const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>
    const emailId = typeof data.email_id === 'string' ? data.email_id : ''
    if (!emailId) return null
    return {
      emailId,
      to: Array.isArray(data.to) ? data.to.filter((item): item is string => typeof item === 'string') : [],
      from: typeof data.from === 'string' ? data.from : '',
      subject: typeof data.subject === 'string' ? data.subject : '',
    }
  } catch {
    return null
  }
}

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '')

/** "Ana <ana@x.com>" → { name: 'Ana', address: 'ana@x.com' }. */
export function splitSender(from: string): { name: string; address: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from)
  return match ? { name: match[1].trim(), address: match[2].trim().toLowerCase() } : { name: '', address: from.trim().toLowerCase() }
}

/** What the workflow receives as its trigger data. `event_id` makes a retried delivery run only once. */
export function buildEmailPayload(notice: ReceivedNotice, full: Record<string, unknown> | null): Record<string, unknown> {
  const headers = (full?.headers && typeof full.headers === 'object' ? full.headers : {}) as Record<string, unknown>
  const sender = splitSender(typeof headers.from === 'string' ? headers.from : notice.from)
  const attachments = Array.isArray(full?.attachments) ? (full!.attachments as Array<Record<string, unknown>>).slice(0, 20).map(item => ({
    filename: clip(item.filename, 200), contentType: clip(item.content_type, 100), size: typeof item.size === 'number' ? item.size : null,
  })) : []
  return {
    event_id: `email:${notice.emailId}`,
    kind: 'email_received',
    fromAddress: sender.address,
    fromName: sender.name,
    to: notice.to.slice(0, 20),
    subject: clip(full?.subject ?? notice.subject, 500),
    text: clip(full?.text, 20_000),
    html: clip(full?.html, 20_000),
    messageId: clip(full?.message_id, 300),
    receivedAt: clip(full?.created_at, 40),
    authentication: full?.authentication && typeof full.authentication === 'object' ? full.authentication : null,
    attachments,
  }
}

export const EMAIL_ATTACHMENT_LIMITS = { maxFiles: 5, maxBytes: 5 * 1024 * 1024 } as const

export interface AttachmentCandidate { id: string; filename: string; contentType: string; size: number | null; downloadUrl: string }

/** Pick which attachments to save from Resend's list response: https links only, a few files, none too large. */
export function parseAttachmentList(json: unknown): { keep: AttachmentCandidate[]; skipped: number } {
  const data = json && typeof json === 'object' && Array.isArray((json as { data?: unknown }).data) ? (json as { data: unknown[] }).data : []
  const keep: AttachmentCandidate[] = []
  let skipped = 0
  for (const raw of data) {
    const item = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    const url = typeof item.download_url === 'string' ? item.download_url : ''
    const size = typeof item.size === 'number' ? item.size : null
    const ok = url.startsWith('https://') && (size === null || size <= EMAIL_ATTACHMENT_LIMITS.maxBytes) && keep.length < EMAIL_ATTACHMENT_LIMITS.maxFiles
    if (!ok) { skipped++; continue }
    keep.push({ id: clip(item.id, 100), filename: clip(item.filename, 200) || 'attachment', contentType: clip(item.content_type, 100), size, downloadUrl: url })
  }
  return { keep, skipped }
}

/** Reject oversized inbound attachments while streaming; never buffer an unbounded provider response. */
export class EmailAttachmentTooLargeError extends Error {
  readonly code = 'EMAIL_ATTACHMENT_TOO_LARGE'

  constructor() {
    super('The email attachment exceeds the 5 MiB limit.')
    this.name = 'EmailAttachmentTooLargeError'
  }
}

export async function readEmailAttachmentBytes(response: Response): Promise<Uint8Array> {
  const contentLength = response.headers.get('content-length')
  if (contentLength && /^\\d+$/.test(contentLength.trim())) {
    const declaredBytes = Number(contentLength)
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes > EMAIL_ATTACHMENT_LIMITS.maxBytes) {
      throw new EmailAttachmentTooLargeError()
    }
  }

  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > EMAIL_ATTACHMENT_LIMITS.maxBytes - total) {
        await reader.cancel('email_attachment_too_large').catch(() => undefined)
        throw new EmailAttachmentTooLargeError()
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Office intake triggers get their own address, office-<tag>@domain, tagged by the trigger node id. */
export const officeNodeKey = (nodeId: string) => `office:${nodeId}`
export function officeEmailAddress(nodeId: string, domain: string, serverSecret: string): string {
  return `office-${addressTag(serverSecret, officeNodeKey(nodeId))}@${domain.toLowerCase()}`
}
