import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

const GRAPH = 'https://graph.facebook.com/v21.0'
const MAX_TEXT = 2000 // Messenger rejects text over 2000 characters
const ID = /^[0-9]{5,30}$/

function tokenFrom(ctx: ConnectorContext): string {
  const auth = ctx.auth as Record<string, unknown>
  return String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
}

async function graph(ctx: ConnectorContext, path: string, method: 'GET' | 'POST', params: Record<string, string>, json?: Record<string, unknown>): Promise<ConnectorResponse> {
  const token = tokenFrom(ctx)
  if (!token) return { data: null, error: 'Facebook Page access token is required', code: 'AUTH_MISSING', retryable: false }
  const url = `${GRAPH}/${path.split('/').map(encodeURIComponent).join('/')}`
  try {
    // The token goes in the Authorization header, not the URL, so it never lands in logs.
    const response = await fetchWithoutRedirects(method === 'GET' ? `${url}?${new URLSearchParams(params).toString()}` : url, {
      method,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      ...(json ? { body: JSON.stringify(json) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response)
    if (!response.ok) {
      const providerMessage = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>).message : null
      return {
        data: null,
        error: typeof providerMessage === 'string' ? providerMessage : `Facebook Messenger API error ${response.status}`,
        ...providerStatusFields(response.status, response.headers.get('retry-after')),
      }
    }
    return { data: body }
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : 'Facebook Messenger request failed', code: 'PROVIDER_REQUEST_FAILED', retryable: false }
  }
}

const bad = (error: string): ConnectorResponse => ({ data: null, error, code: 'INVALID_INPUT', retryable: false })

const facebookMessengerConnector: ConnectorDefinition = {
  key: 'facebook_messenger',
  name: 'Facebook Messenger',
  operations: {
    send_message: {
      name: 'Send Message',
      description: 'Send a text reply to a person who messaged your Facebook Page (inside the 24-hour reply window)',
      async execute(ctx, input) {
        const recipient = String(input.recipient_id || '').trim()
        const text = typeof input.text === 'string' ? input.text.trim() : ''
        if (!ID.test(recipient)) return bad('recipient_id must be the sender id (PSID) from the incoming message')
        if (!text) return bad('text is required')
        if (text.length > MAX_TEXT) return bad(`text exceeds the Messenger limit of ${MAX_TEXT} characters`)
        const result = await graph(ctx, 'me/messages', 'POST', {}, { recipient: { id: recipient }, messaging_type: 'RESPONSE', message: { text } })
        if (result.error) return result
        const body = result.data as Record<string, unknown>
        return { data: { recipient_id: body.recipient_id ?? recipient, message_id: body.message_id ?? null } }
      },
    },
    get_profile: {
      name: 'Get Sender Profile',
      description: 'Read the name and profile picture of a person who messaged your Page',
      async execute(ctx, input) {
        const userId = String(input.user_id || '').trim()
        if (!ID.test(userId)) return bad('user_id must be the sender id (PSID) from the incoming message')
        const result = await graph(ctx, userId, 'GET', { fields: 'id,first_name,last_name,profile_pic' })
        return result.error ? result : { data: { profile: result.data } }
      },
    },
    mark_seen: {
      name: 'Mark Message Seen',
      description: 'Show the "seen" mark on the conversation so the customer knows it was read',
      async execute(ctx, input) {
        const recipient = String(input.recipient_id || '').trim()
        if (!ID.test(recipient)) return bad('recipient_id must be the sender id (PSID) from the incoming message')
        const result = await graph(ctx, 'me/messages', 'POST', {}, { recipient: { id: recipient }, sender_action: 'mark_seen' })
        return result.error ? result : { data: { recipient_id: recipient, seen: true } }
      },
    },
    send_typing: {
      name: 'Send Typing Indicator',
      description: 'Show the "typing…" bubble in the conversation while the AI agent drafts a reply. Pairs with the conversation trigger to keep customers engaged during the pipeline.',
      async execute(ctx, input) {
        const recipient = String(input.recipient_id || '').trim()
        if (!ID.test(recipient)) return bad('recipient_id must be the sender id (PSID) from the incoming message')
        const result = await graph(ctx, 'me/messages', 'POST', {}, { recipient: { id: recipient }, sender_action: 'typing_on' })
        return result.error ? result : { data: { recipient_id: recipient, typing: true } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!tokenFrom(ctx)) return false
    const result = await graph(ctx, 'me', 'GET', { fields: 'id,name' })
    if (result.error) {
      recordProbeFailure('facebook_messenger', new Error(result.error))
      return false
    }
    return Boolean(result.data && typeof result.data === 'object' && (result.data as Record<string, unknown>).id)
  },
}

export default facebookMessengerConnector
