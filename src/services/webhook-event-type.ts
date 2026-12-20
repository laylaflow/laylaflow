import crypto from 'crypto'

/** Resolve the provider's canonical event name for exact event allowlists. */
export function resolveWebhookEventType(
  provider: string,
  payload: unknown,
  headers: Headers,
): string | null {
  // These headers are not covered by the provider body HMAC. Their managed
  // subscriptions enforce event selection, so ingress never treats them as a
  // locally authenticated filter boundary.
  if (provider === 'github') return headers.get('x-github-event')?.trim() || null
  if (provider === 'shopify') return headers.get('x-shopify-topic')?.trim() || null

  // Paystack and Flutterwave name the event in the signed JSON body (`event`).
  if ((provider === 'paystack' || provider === 'flutterwave') && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const event = (payload as Record<string, unknown>).event
    if (typeof event === 'string' && event.trim()) return event.trim()
  }

  // Webflow identifies webhook events with triggerType in the signed body.
  if (provider === 'webflow' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const triggerType = (payload as Record<string, unknown>).triggerType
    if (typeof triggerType === 'string' && triggerType.trim()) return triggerType.trim()
  }

  // Intercom authenticates the event topic inside the signed JSON body.
  if (provider === 'intercom' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const topic = (payload as Record<string, unknown>).topic
    if (typeof topic === 'string' && topic.trim()) return topic.trim()
  }

  // BigCommerce's event-type header is also outside the signed body. Resolve
  // only from the HMAC-authenticated payload to prevent header spoofing.
  if (provider === 'bigcommerce') {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
    const body = payload as Record<string, unknown>
    for (const candidate of [body.scope, body.event_type, body.type]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
    }
    return null
  }

  // Meta (WhatsApp Cloud, Instagram, Messenger) identifies the event by the
  // changed field inside the HMAC-signed body, or by a messaging array.
  if (provider === 'meta') return resolveMetaEventType(payload)

  // Telegram: derive from the update object's type key
  if (provider === 'telegram' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const update = payload as Record<string, unknown>
    return Object.keys(update).find((key) => key !== 'update_id' && /^[a-z][a-z0-9_]*$/.test(key)) || null
  }

  // Klaviyo system webhooks batch events and identify each event by topic.
  // A single canonical type is available only when the batch has one topic.
  if (provider === 'klaviyo' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const data = (payload as Record<string, unknown>).data
    if (!Array.isArray(data)) return null
    const topics = Array.from(new Set(data
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      .map((item) => item.topic)
      .filter((topic): topic is string => typeof topic === 'string' && topic.trim().length > 0)))
    return topics.length === 1 ? topics[0] : null
  }

  // Twilio's default form-encoded callbacks use provider-specific status
  // fields rather than a generic "type" property.
  if (provider === 'twilio' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const body = payload as Record<string, unknown>
    const candidates: Array<[string, string]> = [
      ['MessageStatus', 'message'],
      ['SmsStatus', 'message'],
      ['CallStatus', 'call'],
      ['RecordingStatus', 'recording'],
      ['TranscriptionStatus', 'transcription'],
    ]
    for (const [field, prefix] of candidates) {
      const value = body[field]
      if (typeof value === 'string' && value.trim()) return `${prefix}.${value.trim().toLowerCase()}`
    }
    for (const field of ['EventType', 'event_type', 'type']) {
      const value = body[field]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    // Inbound SMS/MMS webhooks have a MessageSid but no status or generic
    // event field; distinguish them from delivery-status callbacks.
    if (typeof body.MessageSid === 'string' && (typeof body.Body === 'string' || typeof body.From === 'string')) {
      return 'message.received'
    }
    if (typeof body.CallSid === 'string' && String(body.Direction || '').toLowerCase() === 'inbound') {
      return 'call.incoming'
    }
  }

  // Calendly's native envelope uses "event" for the event name.
  if (provider === 'calendly' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const event = (payload as Record<string, unknown>).event
    if (typeof event === 'string' && event.trim()) return event.trim()
  }

  // Razorpay's native webhook envelope uses "event" for the event name and
  // "entity": "event" for the envelope type. Prefer the signed event field.
  if (provider === 'razorpay' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const event = (payload as Record<string, unknown>).event
    if (typeof event === 'string' && event.trim()) return event.trim()
  }

  // PayPal's signed webhook envelope uses event_type as the canonical topic.
  if (provider === 'paypal' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const eventType = (payload as Record<string, unknown>).event_type
    if (typeof eventType === 'string' && eventType.trim()) return eventType.trim()
    return null
  }

  // Payload-based event types (type field in the signed body)
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const body = payload as Record<string, unknown>
    // Stripe, Calendly, PayPal, Klaviyo, Twilio, Intercom and Webflow
    const type = body.type
    if (typeof type === 'string' && type.trim()) return type.trim()
    const eventType = body.event_type
    if (typeof eventType === 'string' && eventType.trim()) return eventType.trim()
    // Typeform: the payload has a form_response key
    if ('form_response' in body) return 'form_response'
  }
  return null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

/** Return every Meta event field present in a batched webhook, preserving first-seen order. */
export function resolveMetaEventTypes(payload: unknown): string[] {
  const root = asRecord(payload)
  const entries = Array.isArray(root?.entry) ? root.entry : []
  const types: string[] = []
  const seen = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim() || seen.has(value.trim())) return
    const normalized = value.trim()
    seen.add(normalized)
    types.push(normalized)
  }

  for (const rawEntry of entries) {
    const entry = asRecord(rawEntry)
    if (!entry) continue
    for (const rawChange of Array.isArray(entry.changes) ? entry.changes : []) {
      const change = asRecord(rawChange)
      add(change?.field)
    }
    if (Array.isArray(entry.messaging) && entry.messaging.length > 0) add('messaging')
  }
  return types
}

/** Backwards-compatible first event name for callers that only need one label. */
export function resolveMetaEventType(payload: unknown): string | null {
  return resolveMetaEventTypes(payload)[0] || null
}

/** Keep only signed Meta fields selected by the webhook's configured event allowlist. */
export function filterMetaWebhookPayload(payload: unknown, allowedTypes: readonly string[]): unknown {
  if (allowedTypes.length === 0 || allowedTypes.includes('*')) return payload
  const root = asRecord(payload)
  if (!root || !Array.isArray(root.entry)) return payload
  const allowed = new Set(allowedTypes)
  const entry = root.entry.map((rawEntry) => {
    const current = asRecord(rawEntry)
    if (!current) return rawEntry
    const nextEntry: Record<string, unknown> = { ...current }
    if (Array.isArray(current.changes)) {
      nextEntry.changes = current.changes.filter((rawChange) => {
        const change = asRecord(rawChange)
        return Boolean(change && typeof change.field === 'string' && allowed.has(change.field))
      })
    }
    if (Array.isArray(current.messaging) && !allowed.has('messaging')) {
      nextEntry.messaging = []
    }
    return nextEntry
  })
  return { ...root, entry }
}

/**
 * Stable Meta delivery identity. Single-event keys keep their historical
 * format for backwards compatibility. Batched deliveries hash the sorted,
 * unique event IDs so a new event later in the batch is not hidden by an
 * unchanged first message/comment ID.
 */
export function resolveMetaDeliveryKey(payload: unknown): string | null {
  const root = asRecord(payload)
  const entries = Array.isArray(root?.entry) ? root.entry : []
  const identities = new Set<string>()
  const add = (kind: string, value: unknown) => {
    if (typeof value === 'string' && value.trim()) identities.add(`${kind}:${value.trim()}`)
  }

  for (const rawEntry of entries) {
    const entry = asRecord(rawEntry)
    if (!entry) continue
    for (const rawChange of Array.isArray(entry.changes) ? entry.changes : []) {
      const change = asRecord(rawChange)
      const value = asRecord(change?.value)
      if (!value) continue
      const field = typeof change?.field === 'string' ? change.field : 'event'
      for (const rawMessage of Array.isArray(value.messages) ? value.messages : []) {
        add('message', asRecord(rawMessage)?.id)
      }
      for (const rawStatus of Array.isArray(value.statuses) ? value.statuses : []) {
        // A WhatsApp delivery/read status shares the original message ID.
        // Keep it distinct from the inbound message so it cannot be deduped away.
        add('status', asRecord(rawStatus)?.id)
      }
      if (field === 'comments' || field === 'feed') {
        add('comment', value.comment_id || value.id)
      } else if (field === 'mentions' || field === 'mention') {
        add('mention', value.comment_id || value.id || value.media_id)
      } else if (field !== 'messages') {
        add(field, value.comment_id || value.id || value.media_id)
      }
    }
    for (const rawMessaging of Array.isArray(entry.messaging) ? entry.messaging : []) {
      const messaging = asRecord(rawMessaging)
      if (!messaging) continue
      add('message', asRecord(messaging.message)?.mid)
      add('read', asRecord(messaging.read)?.mid)
      add('postback', asRecord(messaging.postback)?.mid)
      const delivery = asRecord(messaging.delivery)
      for (const mid of Array.isArray(delivery?.mids) ? delivery.mids : []) add('delivery', mid)
    }
  }

  const keys = [...identities].sort()
  if (keys.length === 0) return null
  if (keys.length === 1) {
    const separator = keys[0].indexOf(':')
    const kind = keys[0].slice(0, separator)
    const id = keys[0].slice(separator + 1)
    if (kind === 'status' || kind === 'delivery' || kind === 'read' || kind === 'postback') return `meta:${kind}:${id}`
    // Preserve the historical single-message/comment/mention key format.
    return `meta:${id}`
  }
  const digest = crypto.createHash('sha256').update(keys.join('|')).digest('hex')
  return `meta:batch:${digest}`
}
