/**
 * Provider-neutral social event envelope for Meta webhook deliveries.
 *
 * Meta batches changes and messages in a single HTTP request. Keep the original
 * provider payload intact for backwards compatibility, and expose a bounded,
 * secret-free list at triggerData.socialEvents so workflows can use one
 * consistent shape across WhatsApp, Messenger, Instagram and Facebook Pages.
 */
export type MetaSocialPlatform = 'whatsapp' | 'instagram' | 'facebook' | 'messenger'
export type NormalizedSocialKind = 'message' | 'comment' | 'mention' | 'message_status'

export interface NormalizedSocialEvent {
  id: string | null
  platform: string
  kind: NormalizedSocialKind
  sourceEventType: string
  direction: 'inbound' | 'outbound' | 'system'
  accountId: string
  senderId: string
  senderName: string
  recipientId: string
  text: string
  messageType: string
  timestamp: string
  conversationId: string
  postId: string
  mediaId: string
  status: string
  attachments: Array<{ type: string; id: string; url: string; mimeType: string; filename: string }>
}

const MAX_EVENTS = 100
const MAX_TEXT = 10_000
const MAX_ID = 200
const MAX_ATTACHMENTS = 10

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function string(value: unknown, max = MAX_ID): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' && Number.isFinite(value) ? String(value).slice(0, max) : ''
}

function isoTimestamp(value: unknown): string {
  const raw = string(value, 64)
  if (!raw) return ''
  const numeric = Number(raw)
  const date = Number.isFinite(numeric) && numeric > 0
    ? new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric)
    : new Date(raw)
  return Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

function textFromMessage(message: Record<string, unknown>, contacts: Map<string, string>): string {
  const text = record(message.text)
  const button = record(message.button)
  const interactive = record(message.interactive)
  const buttonReply = record(interactive.button_reply)
  const listReply = record(interactive.list_reply)
  const location = record(message.location)
  const contact = record(message.contacts)
  const profile = record(contact.profile)
  const candidates = [
    text.body, button.text, buttonReply.title, listReply.title,
    location.name, location.address, profile.name,
  ]
  const found = candidates.find(value => typeof value === 'string' && value.trim())
  if (typeof found === 'string') return found.slice(0, MAX_TEXT)
  const from = string(message.from)
  return from && contacts.has(from) ? contacts.get(from)!.slice(0, MAX_TEXT) : ''
}

function attachmentsFrom(items: unknown, includeUrl: boolean): NormalizedSocialEvent['attachments'] {
  if (!Array.isArray(items)) return []
  return items.slice(0, MAX_ATTACHMENTS).map(item => {
    const value = record(item)
    const payload = record(value.payload)
    return {
      type: string(value.type, 40),
      id: string(value.id || payload.id),
      url: includeUrl ? string(payload.url, 2000) : '',
      mimeType: string(value.mime_type, 120),
      filename: string(value.filename, 255),
    }
  }).filter(item => item.type || item.id || item.url)
}

/** Runtime guard for the shared social-event envelope used by webhook and polling triggers. */
export function isNormalizedSocialEvent(value: unknown): value is NormalizedSocialEvent {
  const raw = record(value)
  return typeof raw.id === 'string' && raw.id.length > 0
    && typeof raw.platform === 'string' && raw.platform.length > 0
    && (raw.kind === 'message' || raw.kind === 'comment' || raw.kind === 'mention' || raw.kind === 'message_status')
    && typeof raw.text === 'string'
    && typeof raw.timestamp === 'string'
}
 
/** Add the same social-event access path to polling-trigger executions as webhook-trigger executions. */
export function attachSocialEventToTriggerData<T extends Record<string, unknown>>(
  triggerData: T,
  payload: unknown,
): T & { socialEvent?: NormalizedSocialEvent; socialEvents?: NormalizedSocialEvent[] } {
  if (!isNormalizedSocialEvent(payload)) return triggerData
  return { ...triggerData, socialEvent: payload, socialEvents: [payload] }
}

function baseEvent(platform: MetaSocialPlatform, kind: NormalizedSocialKind, accountId: string, sourceEventType: string): NormalizedSocialEvent {
  return {
    id: null, platform, kind, sourceEventType, direction: kind === 'message_status' ? 'system' : 'inbound',
    accountId, senderId: '', senderName: '', recipientId: '', text: '',
    messageType: '', timestamp: '', conversationId: '', postId: '', mediaId: '',
    status: '', attachments: [],
  }
}

/** Normalize all message/comment/mention/status events in a Meta webhook batch. */
export function normalizeMetaSocialEvents(payload: unknown): NormalizedSocialEvent[] {
  const root = record(payload)
  const object = string(root.object, 80)
  const platform: MetaSocialPlatform = object === 'whatsapp_business_account'
    ? 'whatsapp'
    : object === 'instagram'
      ? 'instagram'
      : 'facebook'
  const entries = Array.isArray(root.entry) ? root.entry.slice(0, MAX_EVENTS) : []
  const events: NormalizedSocialEvent[] = []

  for (const rawEntry of entries) {
    const entry = record(rawEntry)
    const accountId = string(entry.id)
    const messaging = Array.isArray(entry.messaging) ? entry.messaging : []
    for (const rawMessage of messaging) {
      if (events.length >= MAX_EVENTS) return events
      const item = record(rawMessage)
      const message = record(item.message)
      const sender = record(item.sender)
      const recipient = record(item.recipient)
      if (Object.keys(message).length > 0) {
        const isEcho = message.is_echo === true
        const event = baseEvent(platform === 'instagram' ? 'instagram' : 'messenger', 'message', accountId, 'messaging')
        event.id = string(message.mid) || null
        event.direction = isEcho ? 'outbound' : 'inbound'
        event.senderId = string(sender.id)
        event.recipientId = string(recipient.id)
        event.text = string(message.text, MAX_TEXT)
        event.messageType = 'text'
        event.timestamp = isoTimestamp(item.timestamp)
        event.conversationId = string(record(message.reply_to).mid)
        event.attachments = attachmentsFrom(message.attachments, true)
        events.push(event)
      } else if (Object.keys(record(item.delivery)).length || Object.keys(record(item.read)).length) {
        const delivery = record(item.delivery)
        const read = record(item.read)
        const event = baseEvent(platform === 'instagram' ? 'instagram' : 'messenger', 'message_status', accountId, 'messaging')
        event.id = string((Array.isArray(delivery.mids) ? delivery.mids[0] : null) || read.mid) || null
        event.senderId = string(sender.id)
        event.recipientId = string(recipient.id)
        event.status = Object.keys(delivery).length ? 'delivered' : 'read'
        event.timestamp = isoTimestamp(item.timestamp)
        events.push(event)
      }
    }

    const changes = Array.isArray(entry.changes) ? entry.changes : []
    for (const rawChange of changes) {
      if (events.length >= MAX_EVENTS) return events
      const change = record(rawChange)
      const field = string(change.field, 80).toLowerCase()
      const value = record(change.value)
      if (field === 'messages' && platform === 'whatsapp') {
        const contacts = new Map<string, string>()
        for (const contact of Array.isArray(value.contacts) ? value.contacts : []) {
          const c = record(contact)
          const profile = record(c.profile)
          const waId = string(c.wa_id)
          const name = string(profile.name, 200)
          if (waId && name) contacts.set(waId, name)
        }
        for (const rawMessage of Array.isArray(value.messages) ? value.messages : []) {
          if (events.length >= MAX_EVENTS) return events
          const message = record(rawMessage)
          const event = baseEvent('whatsapp', 'message', accountId, 'messages')
          event.id = string(message.id) || null
          event.senderId = string(message.from)
          event.senderName = contacts.get(event.senderId) || ''
          event.recipientId = string(record(value.metadata).phone_number_id)
          event.messageType = string(message.type, 40)
          event.text = textFromMessage(message, contacts)
          event.timestamp = isoTimestamp(message.timestamp)
          event.conversationId = string(record(message.context).id)
          const media = record(message[event.messageType])
          if (Object.keys(media).length) {
            event.mediaId = string(media.id)
            event.attachments = [{
              type: event.messageType, id: event.mediaId, url: '',
              mimeType: string(media.mime_type, 120), filename: string(media.filename, 255),
            }]
          }
          events.push(event)
        }
        for (const rawStatus of Array.isArray(value.statuses) ? value.statuses : []) {
          if (events.length >= MAX_EVENTS) return events
          const status = record(rawStatus)
          const event = baseEvent('whatsapp', 'message_status', accountId, 'messages')
          event.id = string(status.id) || null
          event.recipientId = string(status.recipient_id)
          event.status = string(status.status, 40)
          event.timestamp = isoTimestamp(status.timestamp)
          event.conversationId = string(record(status.conversation).id)
          events.push(event)
        }
        continue
      }

      if (field === 'comments' || field === 'feed') {
        const item = string(value.item, 40).toLowerCase()
        const verb = string(value.verb, 40).toLowerCase()
        if (field === 'feed' && item && item !== 'comment') continue
        if (field === 'feed' && verb && verb !== 'add') continue
        const from = record(value.from)
        const event = baseEvent(platform, 'comment', accountId, field)
        event.id = string(value.comment_id || value.id) || null
        event.senderId = string(from.id)
        event.senderName = string(from.name, 200)
        event.text = string(value.message || value.text, MAX_TEXT)
        event.timestamp = isoTimestamp(value.created_time || value.timestamp)
        event.postId = string(value.post_id || record(value.post).id)
        event.mediaId = string(record(value.media).id || value.media_id)
        event.conversationId = event.postId
        events.push(event)
        continue
      }

      if (field === 'mentions' || field === 'mention') {
        const from = record(value.from)
        const event = baseEvent(platform, 'mention', accountId, field)
        event.id = string(value.comment_id || value.id || value.media_id) || null
        event.senderId = string(from.id)
        event.senderName = string(from.name, 200)
        event.text = string(value.text || value.message, MAX_TEXT)
        event.timestamp = isoTimestamp(value.created_time || value.timestamp)
        event.postId = string(value.post_id)
        event.mediaId = string(value.media_id || record(value.media).id)
        events.push(event)
      }
    }
  }
  return events
}
