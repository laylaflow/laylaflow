// "Respond to Webhook": lets a workflow answer the HTTP request that started it.
//
// The webhook trigger chooses how the caller gets its answer:
//   - immediately (default): 200 as soon as the run is queued, exactly as before.
//   - respond_node: the endpoint waits (up to a limit) until a Respond to Webhook step runs, then sends
//     that step's status, headers and body. A run that ends without replying, fails, or takes too long
//     falls back to a plain acknowledgement, so a caller never hangs.
//
// Replies are served from the app's own origin, so they are never HTML: JSON or plain text only,
// with headers that stop a browser from interpreting them as a page.

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export const RESPONSE_MAX_BYTES = 256 * 1024
export const RESPONSE_WAIT_DEFAULT_SECONDS = 20
export const RESPONSE_WAIT_MAX_SECONDS = 50
const MAX_CONCURRENT_WAITS = 200
const MAX_HEADERS = 20

export interface WebhookReply {
  status: number
  headers: Record<string, string>
  contentType: 'application/json' | 'text/plain; charset=utf-8'
  body: string
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
// Headers a workflow may not set: they could change framing, cookies, redirects or cross-origin access.
const BLOCKED_HEADERS = new Set([
  'set-cookie', 'set-cookie2', 'location', 'content-length', 'content-encoding', 'content-type', 'transfer-encoding', 'connection',
  'keep-alive', 'host', 'upgrade', 'te', 'trailer', 'proxy-authenticate', 'www-authenticate', 'content-security-policy',
  'x-content-type-options', 'strict-transport-security', 'refresh', 'link',
])

function readHeaderMap(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    if (!raw.trim()) return {}
    try { const parsed = JSON.parse(raw) as unknown; return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {} } catch { return {} }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
}

/** Turn the node's settings into a reply that is safe to send, or say what is wrong. */
export function buildWebhookReply(data: Record<string, unknown>): { ok: true; reply: WebhookReply } | { ok: false; message: string } {
  const rawStatus = data.statusCode === undefined || data.statusCode === '' ? 200 : Number(data.statusCode)
  if (!Number.isInteger(rawStatus) || rawStatus < 200 || rawStatus > 599 || (rawStatus >= 300 && rawStatus < 400)) {
    return { ok: false, message: 'Status code must be 200-299, 400-499 or 500-599.' }
  }
  const asText = data.contentType === 'text'
  const contentType = asText ? 'text/plain; charset=utf-8' : 'application/json'
  const noBody = rawStatus === 204 || rawStatus === 205
  let body = ''
  if (!noBody) {
    const value = data.body
    if (asText) {
      body = value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value)
    } else if (value === undefined || value === null || value === '') {
      body = '{}'
    } else if (typeof value === 'string') {
      try { body = JSON.stringify(JSON.parse(value)) } catch { return { ok: false, message: 'Body is not valid JSON. Use an object like {"ok":true}, or switch the type to text.' } }
    } else {
      body = JSON.stringify(value)
    }
  }
  if (Buffer.byteLength(body, 'utf8') > RESPONSE_MAX_BYTES) return { ok: false, message: `Body is larger than ${RESPONSE_MAX_BYTES / 1024} KB.` }

  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(readHeaderMap(data.headers))) {
    if (Object.keys(headers).length >= MAX_HEADERS) break
    const lower = name.toLowerCase()
    if (!HEADER_NAME.test(name) || BLOCKED_HEADERS.has(lower) || lower.startsWith('access-control-') || lower.startsWith('sec-')) continue
    const text = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
    if (!text || text.length > 512 || /[\r\n\0]/.test(text)) continue
    headers[lower] = text
  }
  return { ok: true, reply: { status: rawStatus, headers, contentType, body } }
}

/** Headers added to every reply so a browser never treats it as a page. */
export function replyHeaders(reply: WebhookReply): Record<string, string> {
  return {
    'cache-control': 'no-store',
    ...reply.headers,
    'content-type': reply.contentType,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
  }
}

export interface ResponseMode { mode: 'immediately' | 'respond_node'; timeoutSeconds: number }

/** How the webhook trigger in this workflow wants to answer its caller. */
export function readResponseMode(definition: unknown, path: string): ResponseMode {
  const nodes = (definition && typeof definition === 'object' && Array.isArray((definition as { nodes?: unknown }).nodes)
    ? (definition as { nodes: Array<Record<string, unknown>> }).nodes : [])
  const triggers = nodes.filter(node => node && node.type === 'webhook_trigger')
  const match = triggers.find(node => String(((node.data as Record<string, unknown> | undefined) ?? {}).path || '') === path) ?? triggers[0]
  const data = ((match?.data as Record<string, unknown> | undefined) ?? {})
  if (data.responseMode !== 'respond_node') return { mode: 'immediately', timeoutSeconds: RESPONSE_WAIT_DEFAULT_SECONDS }
  const seconds = Number(data.responseTimeoutSeconds ?? RESPONSE_WAIT_DEFAULT_SECONDS)
  return {
    mode: 'respond_node',
    timeoutSeconds: Number.isFinite(seconds) ? Math.min(RESPONSE_WAIT_MAX_SECONDS, Math.max(1, Math.trunc(seconds))) : RESPONSE_WAIT_DEFAULT_SECONDS,
  }
}

/** Store the reply for an execution. The first reply wins; a later one is ignored. */
export async function storeWebhookReply(executionId: string, orgId: string, reply: WebhookReply): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.webhook_responses)
    .upsert({ execution_id: executionId, org_id: orgId, status: reply.status, headers: reply.headers, body: reply.body, content_type: reply.contentType }, { onConflict: 'execution_id', ignoreDuplicates: true })
    .select('execution_id')
  if (error) throw error
  return Array.isArray(data) && data.length > 0
}

export type WaitOutcome =
  | { kind: 'reply'; reply: WebhookReply }
  | { kind: 'finished'; status: string }
  | { kind: 'timeout' }
  | { kind: 'busy' }

export interface WaitDeps {
  readReply(executionId: string): Promise<WebhookReply | null>
  readStatus(executionId: string): Promise<string | null>
  sleep(ms: number): Promise<void>
  now(): number
}

const realDeps: WaitDeps = {
  async readReply(executionId) {
    const { data, error } = await supabaseAdmin.from(TABLES.webhook_responses).select('status, headers, body, content_type').eq('execution_id', executionId).maybeSingle()
    if (error) { logger.warn({ error, executionId }, 'Webhook reply lookup failed'); return null }
    if (!data) return null
    const row = data as Record<string, unknown>
    return {
      status: Number(row.status),
      headers: (row.headers && typeof row.headers === 'object' ? row.headers : {}) as Record<string, string>,
      contentType: row.content_type === 'text/plain; charset=utf-8' ? 'text/plain; charset=utf-8' : 'application/json',
      body: String(row.body ?? ''),
    }
  },
  async readStatus(executionId) {
    const { data } = await supabaseAdmin.from(TABLES.executions).select('status').eq('id', executionId).maybeSingle()
    return data ? String((data as Record<string, unknown>).status) : null
  },
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
}

const TERMINAL = new Set(['completed', 'failed', 'timeout', 'cancelled', 'interrupted'])
let activeWaits = 0

/** Wait for a reply from the run, or for the run to end, or for the time limit. */
export async function waitForWebhookReply(executionId: string, timeoutMs: number, deps: WaitDeps = realDeps): Promise<WaitOutcome> {
  if (activeWaits >= MAX_CONCURRENT_WAITS) return { kind: 'busy' }
  activeWaits++
  try {
    const deadline = deps.now() + timeoutMs
    let delay = 200
    for (;;) {
      const reply = await deps.readReply(executionId)
      if (reply) return { kind: 'reply', reply }
      const status = await deps.readStatus(executionId)
      if (status && TERMINAL.has(status)) {
        // The reply may have been written in the instant before the run finished.
        const last = await deps.readReply(executionId)
        return last ? { kind: 'reply', reply: last } : { kind: 'finished', status }
      }
      if (deps.now() >= deadline) return { kind: 'timeout' }
      await deps.sleep(Math.min(delay, Math.max(0, deadline - deps.now())))
      delay = Math.min(500, delay + 100)
    }
  } finally {
    activeWaits--
  }
}

export async function discardWebhookReply(executionId: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.webhook_responses).delete().eq('execution_id', executionId)
  if (error) logger.warn({ error, executionId }, 'Webhook reply cleanup failed')
}
