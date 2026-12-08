import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Help Scout connector (Mailbox API 2.0). Signs in with a Help Scout app ID and app secret (client credentials):
 * each call first swaps them for a short-lived token, so nothing long-lived is stored besides the credential.
 * Docs: https://developer.helpscout.com/mailbox-api/
 * Help Scout replaces a conversation's tags on update, so new tags are merged into the current ones first.
 */
const API = 'https://api.helpscout.net'
const TAG = /^[^\s,;<>"'`]{1,50}$/
export const HELPSCOUT_STATUSES = ['active', 'pending', 'closed']
const MAX_TAGS = 20
const MAX_TEXT_CHARS = 60_000
const MAX_DESCRIPTION_CHARS = 10_000
const MAX_THREADS = 5

function readId(input: Record<string, unknown>): number | { error: string } {
  const id = Number(input.conversation_id)
  return Number.isSafeInteger(id) && id >= 1 ? id : { error: 'conversation_id must be a conversation number' }
}

function stripHtml(html: string): string {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  const raw = await readBoundedJson<unknown>(response)
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
}

function failure(response: Response, body: Record<string, unknown>): ConnectorResponse {
  const embedded = body._embedded && typeof body._embedded === 'object' ? (body._embedded as Record<string, unknown>).errors : undefined
  const first = Array.isArray(embedded) && embedded[0] && typeof embedded[0] === 'object' ? (embedded[0] as Record<string, unknown>).message : undefined
  const message = typeof first === 'string' ? first : typeof body.message === 'string' ? body.message : ''
  return { data: null, error: message ? `Help Scout: ${message}` : `Help Scout API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
}

type Session = { token: string } | { error: ConnectorResponse }

async function signIn(ctx: ConnectorContext): Promise<Session> {
  const { username, password } = ctx.auth
  if (!username || !password) return { error: { data: null, error: 'A Help Scout app ID and app secret are required' } }
  try {
    const response = await fetchWithoutRedirects(`${API}/v2/oauth2/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', client_id: username, client_secret: password }), signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const body = await readBody(response)
    if (!response.ok || typeof body.access_token !== 'string') {
      return { error: { data: null, error: 'Help Scout sign-in failed. Check the app ID and app secret.', ...providerStatusFields(response.status) } }
    }
    return { token: body.access_token }
  } catch (err) {
    return { error: { data: null, error: err instanceof Error ? err.message : 'Help Scout sign-in failed', retryable: false } }
  }
}

async function call(ctx: ConnectorContext, token: string, method: string, path: string, payload?: unknown): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await fetchWithoutRedirects(`${API}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined, signal: ctx.signal ?? AbortSignal.timeout(30000),
  })
  return { response, body: await readBody(response) }
}

function conversationOut(c: Record<string, unknown>): Record<string, unknown> {
  const embedded = c._embedded && typeof c._embedded === 'object' ? c._embedded as Record<string, unknown> : {}
  const threads = (Array.isArray(embedded.threads) ? embedded.threads : []).filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .filter(t => t.type === 'customer' || t.type === 'message' || t.type === 'note')
  const asText = (t: Record<string, unknown>) => stripHtml(typeof t.body === 'string' ? t.body : '')
  const first = threads.length ? threads[threads.length - 1] : undefined // Help Scout lists newest first
  const customer = c.primaryCustomer && typeof c.primaryCustomer === 'object' ? c.primaryCustomer as Record<string, unknown> : {}
  const web = c._links && typeof c._links === 'object' ? ((c._links as Record<string, unknown>).web as Record<string, unknown> | undefined)?.href : undefined
  return {
    id: c.id, subject: c.subject ?? '', status: c.status, number: c.number ?? null,
    description: (first ? asText(first) : typeof c.preview === 'string' ? c.preview : '').slice(0, MAX_DESCRIPTION_CHARS),
    tags: (Array.isArray(c.tags) ? c.tags : []).map(t => (t && typeof t === 'object' ? (t as Record<string, unknown>).tag : t)).filter((t): t is string => typeof t === 'string'),
    customerId: customer.id ?? null, customerEmail: customer.email ?? null,
    threads: threads.slice(0, MAX_THREADS).map(t => ({ type: t.type, createdAt: t.createdAt, text: asText(t).slice(0, 2000) })),
    createdAt: c.createdAt, updatedAt: c.userUpdatedAt ?? c.modifiedAt ?? null,
    url: typeof web === 'string' && web.startsWith('https://secure.helpscout.net/') ? web : `https://secure.helpscout.net/conversation/${String(c.id)}`,
  }
}

const getConversation = async (ctx: ConnectorContext, token: string, id: number) => call(ctx, token, 'GET', `/v2/conversations/${id}?embed=threads`)

const helpscoutConnector: ConnectorDefinition = {
  key: 'helpscout',
  name: 'Help Scout',
  operations: {
    get_conversation: {
      name: 'Get Conversation',
      description: 'Read a conversation',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const id = readId(input)
        if (typeof id !== 'number') return { data: null, error: id.error }
        const session = await signIn(ctx)
        if ('error' in session) return session.error
        try {
          const { response, body } = await getConversation(ctx, session.token, id)
          if (!response.ok) return failure(response, body)
          if (body.id === undefined) return { data: null, error: 'Help Scout returned an invalid conversation' }
          return { data: conversationOut(body) }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Help Scout request failed' }
        }
      },
    },
    update_conversation: {
      name: 'Update Conversation',
      description: 'Add a reply or private note, and change status or tags. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const id = readId(input)
        if (typeof id !== 'number') return { data: null, error: id.error }
        const text = typeof input.comment === 'string' ? input.comment.trim() : ''
        let status = ''
        if (input.status !== undefined && input.status !== '') {
          if (typeof input.status !== 'string' || !HELPSCOUT_STATUSES.includes(input.status)) return { data: null, error: `status must be one of ${HELPSCOUT_STATUSES.join(', ')}` }
          status = input.status
        }
        let newTags: string[] = []
        if (input.add_tags !== undefined && input.add_tags !== null && input.add_tags !== '') {
          if (!Array.isArray(input.add_tags) || input.add_tags.length > MAX_TAGS) return { data: null, error: `add_tags must be a list of at most ${MAX_TAGS} tags` }
          newTags = input.add_tags.map(t => (typeof t === 'string' ? t.trim() : ''))
          if (newTags.some(t => !TAG.test(t))) return { data: null, error: 'Tags may not contain spaces, commas, semicolons or quotes' }
        }
        if (!text && !status && !newTags.length) return { data: null, error: 'Nothing to update: add a comment, status or tags' }

        const session = await signIn(ctx)
        if ('error' in session) return session.error
        const done: string[] = []
        const stopped = (what: string, f: ConnectorResponse): ConnectorResponse => ({ data: null, error: done.length ? `${done.join(' and ')}, but ${what}: ${f.error}` : String(f.error), retryable: false })
        try {
          // The reply needs the customer, and the tags need the current tags, so read the conversation once up front.
          const current = await getConversation(ctx, session.token, id)
          if (!current.response.ok) return { ...failure(current.response, current.body), retryable: false }
          const customer = current.body.primaryCustomer && typeof current.body.primaryCustomer === 'object' ? (current.body.primaryCustomer as Record<string, unknown>).id : undefined

          if (text) {
            const body = text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n\n(shortened)` : text
            const isPublic = input.public === true
            if (isPublic && typeof customer !== 'number') return { data: null, error: 'Help Scout did not return the customer for this conversation, so a reply cannot be sent', retryable: false }
            const res = isPublic
              ? await call(ctx, session.token, 'POST', `/v2/conversations/${id}/reply`, { customer: { id: customer }, text: body, draft: false })
              : await call(ctx, session.token, 'POST', `/v2/conversations/${id}/notes`, { text: body })
            if (!res.response.ok) return stopped('', failure(res.response, res.body))
            done.push(isPublic ? 'The reply was sent' : 'The note was added')
          }
          if (status) {
            const res = await call(ctx, session.token, 'PATCH', `/v2/conversations/${id}`, [{ op: 'replace', path: '/status', value: status }])
            if (!res.response.ok) return stopped('the status could not be changed', failure(res.response, res.body))
            done.push('the status was changed')
          }
          if (newTags.length) {
            const existing = conversationOut(current.body).tags as string[]
            const res = await call(ctx, session.token, 'PUT', `/v2/conversations/${id}/tags`, { tags: [...new Set([...existing, ...newTags])] })
            if (!res.response.ok) return stopped('the tags could not be changed', failure(res.response, res.body))
          }
          const out = await getConversation(ctx, session.token, id)
          const data = out.response.ok && out.body.id !== undefined ? conversationOut(out.body) : { id }
          return { data: { ...data, commentAdded: Boolean(text), commentPublic: Boolean(text) && input.public === true } }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Help Scout request failed'
          return { data: null, error: done.length ? `${done.join(' and ')}, but then: ${message}` : message, retryable: false }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const session = await signIn(ctx)
    if ('token' in session) return true
    recordProbeFailure('helpscout', new Error(session.error.error || 'Help Scout sign-in failed'))
    return false
  },
}

export default helpscoutConnector
