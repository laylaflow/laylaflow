import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Telegram Bot connector — uses a Bot Token issued by @BotFather.
 * The token goes in the credential's botToken (or apiKey) field, and is sent
 * in the URL path on every call.
 * API: https://core.telegram.org/bots/api
 */
const telegramConnector: ConnectorDefinition = {
  key: 'telegram',
  name: 'Telegram Bot',
  operations: {
    send_message: {
      name: 'Send Message',
      description: 'Send a text message to a chat. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Telegram bot token is required' }
        const chatId = String(input.chat_id || '')
        if (!chatId) return { data: null, error: 'chat_id is required' }
        const text = String(input.text || '')
        if (!text) return { data: null, error: 'text is required' }
        const payload: Record<string, unknown> = { chat_id: chatId, text }
        if (input.parse_mode) payload.parse_mode = String(input.parse_mode)
        if (input.disable_preview) payload.disable_web_page_preview = Boolean(input.disable_preview)
        try {
          const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const desc = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
            return { data, error: desc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message_id: ((data as Record<string, unknown>).result as Record<string, unknown>)?.message_id, message: (data as Record<string, unknown>).result } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Telegram request failed' } }
      },
    },
    send_typing: {
      name: 'Send Typing Indicator',
      description: 'Show the "typing…" status in the chat while the AI agent drafts a reply. Pairs with the conversation trigger to keep customers engaged during the pipeline.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Telegram bot token is required' }
        const chatId = String(input.chat_id || '')
        if (!chatId) return { data: null, error: 'chat_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/sendChatAction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ chat_id: chatId, action: 'typing' }),
            signal: ctx.signal ?? AbortSignal.timeout(10000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const desc = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
            return { data, error: desc }
          }
          return { data: { chat_id: chatId, typing: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Telegram request failed' } }
      },
    },
    send_photo: {
      name: 'Send Photo',
      description: 'Send a photo to a chat. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Telegram bot token is required' }
        const chatId = String(input.chat_id || '')
        if (!chatId) return { data: null, error: 'chat_id is required' }
        const photo = String(input.photo || '')
        if (!photo) return { data: null, error: 'photo (URL or file_id) is required' }
        const payload: Record<string, unknown> = { chat_id: chatId, photo }
        if (input.caption) payload.caption = String(input.caption)
        if (input.parse_mode) payload.parse_mode = String(input.parse_mode)
        try {
          const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/sendPhoto`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const desc = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
            return { data, error: desc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message_id: ((data as Record<string, unknown>).result as Record<string, unknown>)?.message_id, message: (data as Record<string, unknown>).result } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Telegram request failed' } }
      },
    },
    get_updates: {
      name: 'Get Updates',
      description: 'Poll for messages sent to the bot (long polling)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Telegram bot token is required' }
        const timeout = Math.min(Math.max(Math.trunc(Number(input.timeout || 0)), 0), 50)
        const offset = input.offset !== undefined ? Number(input.offset) : undefined
        const limit = clampPageSize(input.limit, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (timeout > 0) params.set('timeout', String(timeout))
        if (offset !== undefined && Number.isFinite(offset)) params.set('offset', String(offset))
        try {
          const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/getUpdates?${params.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(60000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const desc = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
            return { data, error: desc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { updates: ((data as Record<string, unknown>).result as unknown[]) || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Telegram request failed' } }
      },
    },
    get_me: {
      name: 'Get Bot Info',
      description: 'Return the bot\'s identity (id, username, display name)',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Telegram bot token is required' }
        try {
          const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/getMe`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(15000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const desc = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
            return { data, error: desc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { bot: (data as Record<string, unknown>).result } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Telegram request failed' } }
      },
    },
    send_document: {
      name: 'Send Document',
      description: 'Send a document (file) to a chat. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Telegram bot token is required' }
        const chatId = String(input.chat_id || '')
        if (!chatId) return { data: null, error: 'chat_id is required' }
        const document = String(input.document || '')
        if (!document) return { data: null, error: 'document (URL or file_id) is required' }
        const payload: Record<string, unknown> = { chat_id: chatId, document }
        if (input.caption) payload.caption = String(input.caption)
        try {
          const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/sendDocument`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const desc = typeof (data as Record<string, unknown>)?.description === 'string' ? String((data as Record<string, unknown>).description) : `Telegram API error ${response.status}`
            return { data, error: desc, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message_id: ((data as Record<string, unknown>).result as Record<string, unknown>)?.message_id, message: (data as Record<string, unknown>).result } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Telegram request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`https://api.telegram.org/bot${token}/getMe`, {
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('telegram', probeError); return false }
  },
}

export default telegramConnector
