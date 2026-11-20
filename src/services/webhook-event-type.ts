/** Resolve the provider's canonical event name for exact event allowlists. */
export function resolveWebhookEventType(
  provider: string,
  payload: unknown,
  headers: Headers,
): string | null {
  if (provider === 'github') return headers.get('x-github-event')?.trim() || null
  if (provider === 'shopify') return headers.get('x-shopify-topic')?.trim() || null
  if (provider === 'telegram' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const update = payload as Record<string, unknown>
    // Telegram Update contains update_id plus exactly one update-type property.
    // Deriving that key keeps new Bot API update types filterable without a code deploy.
    return Object.keys(update).find((key) => key !== 'update_id' && /^[a-z][a-z0-9_]*$/.test(key)) || null
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const type = (payload as Record<string, unknown>).type
    if (typeof type === 'string' && type.trim()) return type.trim()
  }
  return null
}
