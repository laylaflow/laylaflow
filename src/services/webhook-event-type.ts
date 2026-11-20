const TELEGRAM_UPDATE_TYPES = [
  'message', 'edited_message', 'channel_post', 'edited_channel_post',
  'business_connection', 'business_message', 'edited_business_message', 'deleted_business_messages',
  'message_reaction', 'message_reaction_count', 'inline_query', 'chosen_inline_result',
  'callback_query', 'shipping_query', 'pre_checkout_query', 'purchased_paid_media',
  'poll', 'poll_answer', 'my_chat_member', 'chat_member', 'chat_join_request',
  'chat_boost', 'removed_chat_boost',
] as const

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
    return TELEGRAM_UPDATE_TYPES.find((type) => Object.prototype.hasOwnProperty.call(update, type)) || null
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const type = (payload as Record<string, unknown>).type
    if (typeof type === 'string' && type.trim()) return type.trim()
  }
  return null
}
