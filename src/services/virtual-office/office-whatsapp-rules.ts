// ===== Virtual Office — WhatsApp channel: settings and what a message becomes (pure) =====

import { randomBytes } from 'node:crypto'
import type { NormalizedSocialEvent } from '@/services/social-event-normalizer'

export const WHATSAPP_CODE_PATTERN = /^[A-Za-z0-9_-]{20,40}$/
export const PHONE_NUMBER_ID_PATTERN = /^[0-9]{5,30}$/
export const MIN_APP_SECRET_LENGTH = 16
export const MAX_APP_SECRET_LENGTH = 200

export interface WhatsappSettings {
  enabled: boolean
  phoneNumberId: string | null
  /** A new Meta app secret to store. Undefined keeps the one already saved. */
  appSecret?: string
}

export const newWhatsappCode = (): string => randomBytes(18).toString('base64url')
export const newVerifyToken = (): string => randomBytes(24).toString('base64url')

export function parseWhatsappSettings(input: unknown): { ok: true; settings: WhatsappSettings } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'Send the WhatsApp settings as an object.' }
  const { enabled, phoneNumberId, appSecret } = input as Record<string, unknown>
  if (typeof enabled !== 'boolean') return { ok: false, message: 'Say whether WhatsApp is on or off.' }
  let phone: string | null = null
  if (phoneNumberId !== undefined && phoneNumberId !== null && phoneNumberId !== '') {
    if (typeof phoneNumberId !== 'string' || !PHONE_NUMBER_ID_PATTERN.test(phoneNumberId.trim())) return { ok: false, message: 'The phone number ID is the number from your Meta dashboard, 5 to 30 digits.' }
    phone = phoneNumberId.trim()
  }
  const settings: WhatsappSettings = { enabled, phoneNumberId: phone }
  if (appSecret !== undefined && appSecret !== null && appSecret !== '') {
    if (typeof appSecret !== 'string') return { ok: false, message: 'The app secret must be text.' }
    const secret = appSecret.trim()
    if (secret.length < MIN_APP_SECRET_LENGTH || secret.length > MAX_APP_SECRET_LENGTH || /\s/.test(secret)) return { ok: false, message: 'That does not look like a Meta app secret. Copy it again from App settings, Basic.' }
    settings.appSecret = secret
  }
  return { ok: true, settings }
}

/** A channel can only be switched on once it can verify messages and knows which number is its own. */
export function channelNotReadyReason(settings: { phoneNumberId: string | null; hasSecret: boolean }): string | null {
  if (!settings.phoneNumberId) return 'Add the phone number ID before turning WhatsApp on.'
  if (!settings.hasSecret) return 'Add your Meta app secret before turning WhatsApp on. It is how we check that messages really come from Meta.'
  return null
}

/** Only a person's message to this office's own number starts a run. Delivery receipts, our own sends and other numbers do not. */
export function isInboundForNumber(event: NormalizedSocialEvent, phoneNumberId: string): boolean {
  return event.platform === 'whatsapp' && event.kind === 'message' && event.direction === 'inbound' && event.recipientId === phoneNumberId && Boolean(event.senderId) && Boolean(event.id)
}

/** What the first desk receives. The same message delivered twice shares one id, so it starts one run. */
export function whatsappPayload(event: NormalizedSocialEvent): Record<string, unknown> {
  const text = event.text.trim() || `(a ${event.messageType || 'message'} with no text)`
  const name = event.senderName || event.senderId
  return {
    event_id: `whatsapp:${event.id}`,
    kind: 'whatsapp_message',
    source: 'whatsapp',
    subject: `WhatsApp from ${name}: ${text.replace(/\s+/g, ' ').slice(0, 100)}`,
    name,
    fromAddress: `wa:${event.senderId}`,
    whatsapp_number: event.senderId,
    message: text,
    message_type: event.messageType,
    received_at: event.timestamp,
  }
}
