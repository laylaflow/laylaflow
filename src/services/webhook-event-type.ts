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

function firstEntry(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const entry = (payload as Record<string, unknown>).entry
  const first = Array.isArray(entry) ? entry[0] : null
  return first && typeof first === 'object' && !Array.isArray(first) ? first as Record<string, unknown> : null
}

/** "messages" / "comments" / "mentions" (changes[].field) or "messaging" (Messenger/Instagram DMs). */
export function resolveMetaEventType(payload: unknown): string | null {
  const entry = firstEntry(payload)
  if (!entry) return null
  const change = Array.isArray(entry.changes) ? entry.changes[0] : null
  const field = change && typeof change === 'object' ? (change as Record<string, unknown>).field : null
  if (typeof field === 'string' && field.trim()) return field.trim()
  if (Array.isArray(entry.messaging) && entry.messaging.length > 0) return 'messaging'
  return null
}

/** Stable per-delivery key: WhatsApp message id, comment id, or messaging mid. Null when none is present. */
export function resolveMetaDeliveryKey(payload: unknown): string | null {
  const entry = firstEntry(payload)
  if (!entry) return null
  const change = Array.isArray(entry.changes) ? entry.changes[0] : null
  const value = change && typeof change === 'object' ? (change as Record<string, unknown>).value as Record<string, unknown> | undefined : undefined
  const messages = value && Array.isArray(value.messages) ? value.messages[0] : null
  const candidates: unknown[] = [
    messages && typeof messages === 'object' ? (messages as Record<string, unknown>).id : null,
    value?.id,
  ]
  const messaging = Array.isArray(entry.messaging) ? entry.messaging[0] : null
  const message = messaging && typeof messaging === 'object' ? (messaging as Record<string, unknown>).message : null
  candidates.push(message && typeof message === 'object' ? (message as Record<string, unknown>).mid : null)
  const id = candidates.find((v): v is string => typeof v === 'string' && v.trim().length > 0)
  return id ? `meta:${id.trim()}` : null
}
