import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'

const API_ROOT = 'https://api.telegram.org'
const TELEGRAM_EVENT = /^[a-z][a-z0-9_]*$/

type TelegramApiResponse<T> = {
  ok?: boolean
  result?: T
  description?: string
}

export type TelegramWebhookInfo = {
  url: string
  has_custom_certificate: boolean
  pending_update_count: number
  allowed_updates?: string[]
  last_error_date?: number
  last_error_message?: string
}

function validateToken(token: string): string {
  const value = token.trim()
  if (!value || value.length > 256 || !/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(value)) {
    throw new Error('Telegram bot token is invalid')
  }
  return value
}

function validateSecretToken(secretToken: string): string {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secretToken)) {
    throw new Error('Telegram secret token must contain 1–256 letters, numbers, underscores, or hyphens')
  }
  return secretToken
}

function validateAllowedUpdates(events: string[]): string[] {
  if (!events.length || events.length > 20) throw new Error('Select between 1 and 20 Telegram update types')
  const normalized = [...new Set(events.map((event) => event.trim()))]
  if (normalized.some((event) => event === 'update_id' || !TELEGRAM_EVENT.test(event))) {
    throw new Error('Telegram update types must be explicit names such as message or callback_query')
  }
  return normalized
}

async function telegramRequest<T>(
  token: string,
  method: 'setWebhook' | 'deleteWebhook' | 'getWebhookInfo' | 'getMe',
  body?: Record<string, unknown>,
): Promise<T> {
  const botToken = validateToken(token)
  let response: Response
  try {
    response = await fetchWithoutRedirects(`${API_ROOT}/bot${botToken}/${method}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    // Never propagate a fetch error containing the Bot API URL: it embeds the
    // credential token in its path and could otherwise reach application logs.
    throw new Error('Telegram Bot API network or TLS request failed')
  }
  const payload = await readBoundedJson<TelegramApiResponse<T>>(response, 256 * 1024).catch(() => null)
  if (!response.ok || !payload?.ok) {
    const rawMessage = typeof payload?.description === 'string' ? payload.description.slice(0, 250) : `Telegram Bot API request failed (${response.status})`
    throw new Error(rawMessage.replaceAll(botToken, '[redacted]'))
  }
  return payload.result as T
}

export async function createTelegramWebhookSubscription(
  token: string,
  url: string,
  secretToken: string,
  allowedUpdates: string[],
): Promise<{ url: string; allowedUpdates: string[] }> {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) throw new Error('Telegram webhook destination must be a valid HTTPS URL')
  const secret = validateSecretToken(secretToken)
  const events = validateAllowedUpdates(allowedUpdates)
  const result = await telegramRequest<boolean>(token, 'setWebhook', {
    url: parsedUrl.toString(),
    secret_token: secret,
    allowed_updates: events,
    drop_pending_updates: false,
  })
  if (result !== true) throw new Error('Telegram did not confirm webhook registration')
  return { url: parsedUrl.toString(), allowedUpdates: events }
}

export type TelegramBotIdentity = { id: number; username?: string }

export async function getTelegramBotIdentity(token: string): Promise<TelegramBotIdentity> {
  const identity = await telegramRequest<TelegramBotIdentity>(token, 'getMe')
  if (!identity || !Number.isSafeInteger(identity.id) || identity.id < 1) throw new Error('Telegram returned an invalid bot identity')
  return identity
}

export async function getTelegramWebhookSubscription(token: string): Promise<TelegramWebhookInfo> {
  const info = await telegramRequest<TelegramWebhookInfo>(token, 'getWebhookInfo')
  if (!info || typeof info.url !== 'string' || typeof info.pending_update_count !== 'number') {
    throw new Error('Telegram returned an invalid webhook status')
  }
  return info
}

export async function deleteTelegramWebhookSubscription(token: string): Promise<void> {
  const result = await telegramRequest<boolean>(token, 'deleteWebhook', { drop_pending_updates: false })
  if (result !== true) throw new Error('Telegram did not confirm webhook deletion')
}
