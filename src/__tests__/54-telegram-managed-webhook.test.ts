import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  createTelegramWebhookSubscription,
  deleteTelegramWebhookSubscription,
  getTelegramBotIdentity,
  getTelegramWebhookSubscription,
} from '@/services/telegram-webhook-subscriptions'
import { verifyTelegramWebhookSecretToken } from '@/services/webhook-signatures'
import { resolveWebhookEventType } from '@/services/webhook-event-type'

const ROOT = process.cwd()
const originalFetch = globalThis.fetch
const BOT_TOKEN = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_1234567890'

afterEach(() => {
  globalThis.fetch = originalFetch
})

function telegramResponse<T>(result: T) {
  return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('Telegram managed bot webhook', () => {
  test('registers an HTTPS webhook with secret_token and explicit allowed updates', async () => {
    let request: { url: string; method: string; body: Record<string, unknown> } | null = null
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      request = { url: String(input), method: String(init?.method), body: JSON.parse(String(init?.body)) }
      return telegramResponse(true)
    }) as unknown as typeof fetch

    const result = await createTelegramWebhookSubscription(
      BOT_TOKEN,
      'https://flowpilot.example/api/webhooks/telegram-orders',
      'TelegramSecret_123',
      ['message', 'callback_query', 'message'],
    )
    expect(result).toEqual({
      url: 'https://flowpilot.example/api/webhooks/telegram-orders',
      allowedUpdates: ['message', 'callback_query'],
    })
    expect(request as { url: string; method: string; body: Record<string, unknown> } | null).toEqual({
      url: `https://api.telegram.org/bot${BOT_TOKEN}/setWebhook`,
      method: 'POST',
      body: {
        url: 'https://flowpilot.example/api/webhooks/telegram-orders',
        secret_token: 'TelegramSecret_123',
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      },
    })
  })

  test('rejects invalid token, secret token, events, and non-HTTPS destinations before network access', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return telegramResponse(true) }) as unknown as typeof fetch
    await expect(createTelegramWebhookSubscription('bad-token', 'https://flowpilot.example/hooks', 'secret', ['message'])).rejects.toThrow()
    await expect(createTelegramWebhookSubscription(BOT_TOKEN, 'http://flowpilot.example/hooks', 'secret', ['message'])).rejects.toThrow()
    await expect(createTelegramWebhookSubscription(BOT_TOKEN, 'https://flowpilot.example/hooks', 'invalid secret', ['message'])).rejects.toThrow()
    await expect(createTelegramWebhookSubscription(BOT_TOKEN, 'https://flowpilot.example/hooks', 'valid_secret', ['*'])).rejects.toThrow()
    await expect(createTelegramWebhookSubscription(BOT_TOKEN, 'https://flowpilot.example/hooks', 'valid_secret', ['update_id'])).rejects.toThrow()
    await expect(createTelegramWebhookSubscription(BOT_TOKEN, 'https://flowpilot.example/hooks', 'valid_secret', [])).rejects.toThrow()
    expect(called).toBe(false)
  })

  test('resolves the stable Telegram bot ID before managing its single webhook', async () => {
    globalThis.fetch = (async () => telegramResponse({ id: 987654321, is_bot: true, first_name: 'FlowPilot Bot' })) as unknown as typeof fetch
    await expect(getTelegramBotIdentity(BOT_TOKEN)).resolves.toMatchObject({ id: 987654321 })
  })

  test('reads Telegram webhook information and removes a webhook without dropping pending updates', async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        method: String(init?.method),
        url: String(input),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      })
      if (String(input).endsWith('/getWebhookInfo')) {
        return telegramResponse({
          url: 'https://flowpilot.example/api/webhooks/telegram-orders',
          has_custom_certificate: false,
          pending_update_count: 3,
          allowed_updates: ['message', 'callback_query'],
        })
      }
      return telegramResponse(true)
    }) as unknown as typeof fetch

    await expect(getTelegramWebhookSubscription(BOT_TOKEN)).resolves.toMatchObject({
      url: 'https://flowpilot.example/api/webhooks/telegram-orders',
      pending_update_count: 3,
    })
    await expect(deleteTelegramWebhookSubscription(BOT_TOKEN)).resolves.toBeUndefined()
    expect(calls[0].method).toBe('GET')
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: `https://api.telegram.org/bot${BOT_TOKEN}/deleteWebhook`,
      body: { drop_pending_updates: false },
    })
  })

  test('resolves Telegram update types from the update payload', () => {
    const headers = new Headers()
    expect(resolveWebhookEventType('telegram', { update_id: 100, message: { text: 'hello' } }, headers)).toBe('message')
    expect(resolveWebhookEventType('telegram', { update_id: 101, callback_query: { id: 'abc' } }, headers)).toBe('callback_query')
    expect(resolveWebhookEventType('telegram', { update_id: 102 }, headers)).toBeNull()
  })

  test('redacts the bot token from network errors', async () => {
    globalThis.fetch = (async () => { throw new Error(`request failed for ${BOT_TOKEN}`) }) as unknown as typeof fetch
    await expect(getTelegramWebhookSubscription(BOT_TOKEN)).rejects.toThrow('Telegram Bot API network or TLS request failed')
  })

  test('verifies Telegram secret-token headers exactly and rejects malformed values', () => {
    expect(verifyTelegramWebhookSecretToken('TelegramSecret_123', 'TelegramSecret_123')).toBe(true)
    expect(verifyTelegramWebhookSecretToken('TelegramSecret_123', 'TelegramSecret_124')).toBe(false)
    expect(verifyTelegramWebhookSecretToken('TelegramSecret_123', null)).toBe(false)
    expect(verifyTelegramWebhookSecretToken('TelegramSecret_123', 'contains spaces')).toBe(false)
  })

  test('create/delete/rotation/reconciliation are connected to the bot credential and workspace', () => {
    const createRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    const deleteRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    const syncRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    const handler = fs.readFileSync(path.join(ROOT, 'src/services/webhook-handler.ts'), 'utf8')
    const eventType = fs.readFileSync(path.join(ROOT, 'src/services/webhook-event-type.ts'), 'utf8')
    const credentialRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/credentials/[id]/route.ts'), 'utf8')
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0131_telegram_managed_webhook_credentials.sql'), 'utf8')
    const identityMigration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0132_telegram_unique_bot_identity.sql'), 'utf8')
    const validation = fs.readFileSync(path.join(ROOT, 'src/lib/validations.ts'), 'utf8')

    expect(createRoute).toContain(".eq('integration_id', 'telegram')")
    expect(createRoute).toContain('getTelegramWebhookSubscription')
    expect(createRoute).toContain('createTelegramWebhookSubscription')
    expect(createRoute).toContain('signingSecret?.trim() || generateWebhookSecret()')
    expect(createRoute).toContain('existingRemote.url !== endpointUrl')
    expect(createRoute).toContain('getTelegramBotIdentity')
    expect(createRoute).toContain('telegram_bot_id: telegramBotIdToStore')
    expect(createRoute).toContain('telegram_credential_id: telegramCredentialIdToStore')
    expect(deleteRoute).toContain('deleteTelegramWebhookSubscription')
    expect(deleteRoute).toContain('remote.url !== expectedUrl')
    expect(deleteRoute).toContain('createTelegramWebhookSubscription')
    expect(syncRoute).toContain('TELEGRAM_WEBHOOK_RECONCILIATION_RESTORED')
    expect(handler).toContain('verifyTelegramWebhookSecretToken')
    expect(handler).toContain('telegram:')
    expect(eventType).toContain('provider === \'telegram\'')
    expect(credentialRoute).toContain('linkedTelegramWebhooks')
    expect(ui).toContain('Telegram bot credential')
    expect(ui).toContain('Telegram update types (required)')
    expect(ui).toContain('Check Telegram')
    expect(ui).toContain('Restore Telegram webhook')
    expect(migration).toContain('telegram_credential_id')
    expect(identityMigration).toContain('telegram_bot_id')
    expect(validation).toContain('Telegram secret token must contain 1–256')
  })
})
