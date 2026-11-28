// Facebook Messenger "new message" event trigger provider.
//
// Reads the Page's most recently active Messenger conversations and delivers each customer message
// newer than the cursor. Messages the Page itself sent are skipped, so a reply never triggers a reply.
// This needs no webhook set-up in the Meta app, only the pages_messaging permission.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call.
// Payload: message id, text, sender name and sender id (the id to reply to with Send Message), time.
// Never carries the access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { throwForProviderStatus } from './shared'
import { selectNewFacebookItems, type FacebookCursor, type FacebookItem } from './facebook-pages'

const GRAPH = 'https://graph.facebook.com/v21.0'
const CONVERSATIONS_SCANNED = 10
const MESSAGES_PER_CONVERSATION = 10

function readCursor(value: unknown): FacebookCursor {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    lastTimestamp: typeof raw.lastTimestamp === 'string' ? raw.lastTimestamp : '',
    seenAtLast: Array.isArray(raw.seenAtLast) ? raw.seenAtLast.filter((id): id is string => typeof id === 'string').slice(-200) : [],
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Customer messages from a conversations response (the Page's own messages are dropped). Exported for tests. */
export function messagesFromConversations(conversations: Record<string, unknown>[], pageId: string): FacebookItem[] {
  const items: FacebookItem[] = []
  for (const conversation of conversations) {
    const messages = conversation.messages && typeof conversation.messages === 'object' ? (conversation.messages as Record<string, unknown>).data : null
    for (const raw of Array.isArray(messages) ? (messages as Record<string, unknown>[]) : []) {
      const from = raw.from && typeof raw.from === 'object' ? (raw.from as Record<string, unknown>) : {}
      if (str(from.id) === pageId) continue
      const text = str(raw.message)
      if (!text.trim()) continue
      items.push({ id: str(raw.id), kind: 'message', text, createdTime: str(raw.created_time), url: '', postId: str(conversation.id), fromName: str(from.name), fromId: str(from.id) })
    }
  }
  return items
}

export const facebookMessengerEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const token = String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
    const pageId = String(auth.pageId || auth.page_id || '').trim()
    if (!token) throw new EventTriggerPollError('auth', 'Facebook Messenger credential has no access token', 401)
    if (!/^\d{5,30}$/.test(pageId)) throw new EventTriggerPollError('permanent', 'Facebook Messenger credential has no page_id (the Page id)', 400)

    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastTimestamp: new Date().toISOString(), seenAtLast: [] } satisfies FacebookCursor }
    }
    const current = readCursor(cursor)

    const url = `${GRAPH}/${encodeURIComponent(pageId)}/conversations?${new URLSearchParams({
      platform: 'messenger',
      fields: `id,updated_time,messages.limit(${MESSAGES_PER_CONVERSATION}){id,message,from,created_time}`,
      limit: String(CONVERSATIONS_SCANNED),
    }).toString()}`
    const response = await fetchWithoutRedirects(url, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response)
    throwForProviderStatus('Facebook', response, body)
    const conversations = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : []
    const { events } = selectNewFacebookItems(messagesFromConversations(conversations, pageId), current)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : current }
  },
}
