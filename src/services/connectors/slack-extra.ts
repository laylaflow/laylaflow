import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'
/**
 * Slack extra operations (update_message) — send_message is already in integration-manager.ts.
 */
const slackExtraConnector: ConnectorDefinition = {
  key: 'slack',
  name: 'Slack',
  operations: {
    update_message: {
      name: 'Update Message',
      description: 'Update an existing Slack message. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.botToken || ctx.auth.accessToken
        if (!token) return { data: null, error: 'Slack bot token is required' }

        const { channel, ts, text, blocks } = input
        if (!channel || !ts) return { data: null, error: 'channel and ts (timestamp) are required' }

        const body: Record<string, unknown> = { channel: String(channel), ts: String(ts) }
        if (blocks && Array.isArray(blocks)) {
          body.blocks = blocks
        } else {
          body.text = String(text || '')
        }

        try {
          const response = await fetchWithoutRedirects('https://slack.com/api/chat.update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(15000),
          })
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!data.ok) {
            return { data, error: `Slack API error: ${data.error || 'Unknown'}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { messageId: data.ts, channelId: data.channel, updated: true } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Slack update failed' }
        }
      },
    },
    list_channels: {
      name: 'List Channels',
      description: 'List all channels in the workspace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.botToken || ctx.auth.accessToken
        if (!token) return { data: null, error: 'Slack bot token is required' }

        const { limit = 100, types = 'public_channel' } = input
        try {
          const response = await fetchWithoutRedirects(`https://slack.com/api/conversations.list?limit=${clampPageSize(limit, { fallback: 100, max: 200 })}&types=${String(types)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}` },
            signal: ctx.signal ?? AbortSignal.timeout(15000),
          })
          const data = await readBoundedJson(response) as Record<string, unknown>
          if (!data.ok) {
            return { data, error: `Slack API error: ${data.error}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const channels = (data.channels as Array<Record<string, unknown>> || []).map(c => ({
            id: c.id, name: c.name, isChannel: c.is_channel, members: c.num_members,
          }))
          const metadata = data.response_metadata && typeof data.response_metadata === 'object' ? data.response_metadata as Record<string, unknown> : {}
          const nextCursor = typeof metadata.next_cursor === 'string' && metadata.next_cursor !== '' ? metadata.next_cursor : undefined
          return { data: { channels, hasMore: nextCursor !== undefined, nextCursor } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Slack list channels failed' }
        }
      },
    },
  },

  // Without this probe, testCredential falls through to "Unknown integration"
  // for the whole 'slack' key: slack-extra is slack's only registry module
  // (send_message is an inline adapter), so credential validation never worked.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = ctx.auth.botToken || ctx.auth.accessToken
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://slack.com/api/auth.test', {
        headers: { Authorization: `Bearer ${token}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      const data = await readBoundedJson(response) as Record<string, unknown>
      return data.ok === true
    } catch (probeError) {
      recordProbeFailure('slack', probeError)
      return false
    }
  },
}

export default slackExtraConnector
