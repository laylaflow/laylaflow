import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Discord connector — uses a Bot Token (Bearer, prefixed "Bot " by Discord).
 * API: https://discord.com/developers/docs/intro
 */
const discordConnector: ConnectorDefinition = {
  key: 'discord',
  name: 'Discord',
  operations: {
    list_guilds: {
      name: 'List Guilds',
      description: 'List Discord servers (guilds) the bot is a member of',
      async execute(ctx: ConnectorContext): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Discord bot token is required' }
        try {
          const response = await fetchWithoutRedirects('https://discord.com/api/v10/users/@me/guilds', {
            method: 'GET',
            headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Discord API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { guilds: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Discord request failed' } }
      },
    },
    list_channels: {
      name: 'List Channels',
      description: 'List channels in a Discord guild',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Discord bot token is required' }
        const guildId = String(input.guild_id || '')
        if (!guildId) return { data: null, error: 'guild_id is required' }
        try {
          const response = await fetchWithoutRedirects(`https://discord.com/api/v10/guilds/${guildId}/channels`, {
            method: 'GET',
            headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Discord API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { channels: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Discord request failed' } }
      },
    },
    send_message: {
      name: 'Send Message',
      description: 'Post a message to a Discord channel. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Discord bot token is required' }
        const channelId = String(input.channel_id || '')
        if (!channelId) return { data: null, error: 'channel_id is required' }
        const content = String(input.content || '')
        if (!content) return { data: null, error: 'content is required' }
        const payload: Record<string, unknown> = { content }
        if (input.username) payload.username = String(input.username)
        if (input.embeds && Array.isArray(input.embeds)) payload.embeds = input.embeds
        try {
          const response = await fetchWithoutRedirects(`https://discord.com/api/v10/channels/${channelId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Discord API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Discord request failed' } }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List recent messages from a Discord channel',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Discord bot token is required' }
        const channelId = String(input.channel_id || '')
        if (!channelId) return { data: null, error: 'channel_id is required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
        try {
          const response = await fetchWithoutRedirects(`https://discord.com/api/v10/channels/${channelId}/messages?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Discord API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { messages: Array.isArray(data) ? data : [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Discord request failed' } }
      },
    },
    send_embed: {
      name: 'Send Embed',
      description: 'Post a rich embed message to a Discord channel. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Discord bot token is required' }
        const channelId = String(input.channel_id || '')
        if (!channelId) return { data: null, error: 'channel_id is required' }
        const title = String(input.title || '')
        if (!title) return { data: null, error: 'title is required' }
        const embed: Record<string, unknown> = { title }
        if (input.description) embed.description = String(input.description)
        if (input.url) embed.url = String(input.url)
        if (input.color) embed.color = Number(input.color)
        try {
          const response = await fetchWithoutRedirects(`https://discord.com/api/v10/channels/${channelId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ embeds: [embed] }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Discord API error ${response.status}`
            return { data, error: msg, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { id: (data as Record<string, unknown>).id, message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Discord request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.botToken || ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('discord', probeError); return false }
  },
}

export default discordConnector
