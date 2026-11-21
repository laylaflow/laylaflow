/** Resolve the provider's canonical event name for exact event allowlists. */
export function resolveWebhookEventType(
  provider: string,
  payload: unknown,
  headers: Headers,
): string | null {
  // Header-based event types (most reliable)
  if (provider === 'github') return headers.get('x-github-event')?.trim() || null
  if (provider === 'shopify') return headers.get('x-shopify-topic')?.trim() || null
  if (provider === 'bigcommerce') return headers.get('x-bc-event-type')?.trim() || null

  // Telegram: derive from the update object's type key
  if (provider === 'telegram' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const update = payload as Record<string, unknown>
    return Object.keys(update).find((key) => key !== 'update_id' && /^[a-z][a-z0-9_]*$/.test(key)) || null
  }

  // Payload-based event types (type field in the body)
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const body = payload as Record<string, unknown>
    // Stripe, Calendly, PayPal, Razorpay, Klaviyo all use `type` or `event_type`
    const type = body.type
    if (typeof type === 'string' && type.trim()) return type.trim()
    const eventType = body.event_type
    if (typeof eventType === 'string' && eventType.trim()) return eventType.trim()
    // Typeform: the payload has a `form_response` key
    if ('form_response' in body) return 'form_response'
  }
  return null
}
