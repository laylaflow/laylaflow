/** Resolve the provider's canonical event name for exact event allowlists. */
export function resolveWebhookEventType(
  provider: string,
  payload: unknown,
  headers: Headers,
): string | null {
  if (provider === 'github') return headers.get('x-github-event')?.trim() || null
  if (provider === 'shopify') return headers.get('x-shopify-topic')?.trim() || null
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const type = (payload as Record<string, unknown>).type
    if (typeof type === 'string' && type.trim()) return type.trim()
  }
  return null
}
