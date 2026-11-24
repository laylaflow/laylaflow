import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'
import { recordProbeFailure } from './probe-diagnostics'

import { readBoundedJson } from '@/services/http-utils'

const SLACK_TS = /^\d{10}\.\d{6}$/
const SLACK_CHANNEL_ID = /^[CGD][A-Z0-9]{8,}$/
const SLACK_REACTION = /^[a-z0-9_+\-]{1,100}$/

interface SlackCall {
  method: string
  /** GET sends these as a query string; POST sends them as a JSON body. */
  params: Record<string, unknown>
  post?: boolean
}

/** One Slack Web API call. Slack answers most errors with HTTP 200 and { ok: false, error }, which is turned into an error here. */
async function slackCall(ctx: ConnectorContext, call: SlackCall): Promise<{ data: Record<string, unknown> | null; error?: string; status?: Record<string, unknown> }> {
  const token = ctx.auth.botToken || ctx.auth.accessToken
  if (!token) return { data: null, error: 'Slack bot token is required' }
  try {
    let url = `https://slack.com/api/${call.method}`
    const init: Record<string, unknown> = { headers: { Authorization: `Bearer ${token}` } as Record<string, string>, signal: ctx.signal ?? AbortSignal.timeout(15000) }
    if (call.post) {
      init.method = 'POST'
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
      init.body = JSON.stringify(call.params)
    } else {
      const query = new URLSearchParams()
      for (const [k, v] of Object.entries(call.params)) if (v !== undefined && v !== '') query.set(k, String(v))
      url += `?${query.toString()}`
      init.method = 'GET'
    }
    const response = await fetchWithoutRedirects(url, init as RequestInit)
    const data = await readBoundedJson(response) as Record<string, unknown>
    if (!data || data.ok !== true) {
      return { data, error: `Slack API error: ${typeof data?.error === 'string' ? data.error : 'Unknown'}`, status: providerStatusFields(response.status, response.headers.get('retry-after')) }
    }
    return { data }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Slack request failed' }
  }
}

function nextCursorOf(data: Record<string, unknown>): string | undefined {
  const metadata = data.response_metadata && typeof data.response_metadata === 'object' ? data.response_metadata as Record<string, unknown> : {}
  return typeof metadata.next_cursor === 'string' && metadata.next_cursor !== '' ? metadata.next_cursor : undefined
}

const fail = (r: { data: Record<string, unknown> | null; error?: string; status?: Record<string, unknown> }): ConnectorResponse => ({ data: r.data, error: r.error, ...(r.status ?? {}) })

function publicUser(u: Record<string, unknown>) {
  const profile = u.profile && typeof u.profile === 'object' ? u.profile as Record<string, unknown> : {}
  return {
    id: u.id, name: u.name, realName: u.real_name ?? profile.real_name, displayName: profile.display_name,
    email: profile.email, title: profile.title, isBot: Boolean(u.is_bot), deleted: Boolean(u.deleted), timezone: u.tz,
  }
}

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
    delete_message: {
      name: 'Delete Message',
      description: 'Delete a message the bot posted. Destructive and cannot be undone — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const channel = String(input.channel ?? '').trim()
        const ts = String(input.ts ?? '').trim()
        if (!SLACK_CHANNEL_ID.test(channel)) return { data: null, error: 'channel must be a Slack channel ID such as C0123456789' }
        if (!SLACK_TS.test(ts)) return { data: null, error: 'ts must be a Slack message timestamp such as 1700000000.000100' }
        const r = await slackCall(ctx, { method: 'chat.delete', post: true, params: { channel, ts } })
        if (r.error || !r.data) return fail(r)
        return { data: { channelId: r.data.channel, messageId: r.data.ts, deleted: true } }
      },
    },
    add_reaction: {
      name: 'Add Reaction',
      description: 'Add an emoji reaction to a message. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const channel = String(input.channel ?? '').trim()
        const ts = String(input.ts ?? '').trim()
        const name = String(input.name ?? '').trim().replace(/^:|:$/g, '')
        if (!SLACK_CHANNEL_ID.test(channel)) return { data: null, error: 'channel must be a Slack channel ID such as C0123456789' }
        if (!SLACK_TS.test(ts)) return { data: null, error: 'ts must be a Slack message timestamp such as 1700000000.000100' }
        if (!SLACK_REACTION.test(name)) return { data: null, error: 'name must be an emoji name such as white_check_mark (without colons)' }
        const r = await slackCall(ctx, { method: 'reactions.add', post: true, params: { channel, timestamp: ts, name } })
        if (r.error || !r.data) return fail(r)
        return { data: { channelId: channel, messageId: ts, reaction: name, added: true } }
      },
    },
    get_channel_history: {
      name: 'Get Channel History',
      description: 'Read recent messages from a channel the bot is in',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const channel = String(input.channel ?? '').trim()
        if (!SLACK_CHANNEL_ID.test(channel)) return { data: null, error: 'channel must be a Slack channel ID such as C0123456789' }
        for (const key of ['oldest', 'latest'] as const) {
          if (input[key] !== undefined && input[key] !== '' && !SLACK_TS.test(String(input[key]))) return { data: null, error: `${key} must be a Slack timestamp such as 1700000000.000100` }
        }
        const r = await slackCall(ctx, { method: 'conversations.history', params: {
          channel, limit: clampPageSize(input.limit, { fallback: 50, max: 200 }), oldest: input.oldest, latest: input.latest, cursor: input.cursor,
        } })
        if (r.error || !r.data) return fail(r)
        const messages = (Array.isArray(r.data.messages) ? r.data.messages as Array<Record<string, unknown>> : []).map(m => ({
          ts: m.ts, text: m.text, user: m.user, botId: m.bot_id, threadTs: m.thread_ts, replyCount: m.reply_count, subtype: m.subtype,
        }))
        const nextCursor = nextCursorOf(r.data)
        return { data: { messages, hasMore: nextCursor !== undefined, nextCursor } }
      },
    },
    list_users: {
      name: 'List Users',
      description: 'List members of the workspace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const r = await slackCall(ctx, { method: 'users.list', params: { limit: clampPageSize(input.limit, { fallback: 100, max: 200 }), cursor: input.cursor } })
        if (r.error || !r.data) return fail(r)
        const users = (Array.isArray(r.data.members) ? r.data.members as Array<Record<string, unknown>> : []).map(publicUser)
        const nextCursor = nextCursorOf(r.data)
        return { data: { users, hasMore: nextCursor !== undefined, nextCursor } }
      },
    },
    find_user_by_email: {
      name: 'Find User by Email',
      description: 'Look up a workspace member by email address',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const email = String(input.email ?? '').trim()
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { data: null, error: 'email must be a valid email address' }
        const r = await slackCall(ctx, { method: 'users.lookupByEmail', params: { email } })
        if (r.error || !r.data) return fail(r)
        const user = r.data.user && typeof r.data.user === 'object' ? publicUser(r.data.user as Record<string, unknown>) : null
        return { data: { user, found: user !== null } }
      },
    },
    list_channels: {
      name: 'List Channels',
      description: 'List all channels in the workspace',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.botToken || ctx.auth.accessToken
        if (!token) return { data: null, error: 'Slack bot token is required' }

        const { limit = 100, types = 'public_channel', cursor } = input
        const typeList = typeof types === 'string' ? types.split(',').map(value => value.trim()).filter(Boolean) : []
        const allowedTypes = new Set(['public_channel', 'private_channel', 'mpim', 'im'])
        if (typeList.length === 0 || typeList.some(type => !allowedTypes.has(type))) {
          return { data: null, error: 'types must be a comma-separated list of public_channel, private_channel, mpim, or im' }
        }
        if (cursor !== undefined && cursor !== null && typeof cursor !== 'string') {
          return { data: null, error: 'cursor must be a Slack pagination cursor string' }
        }
        const r = await slackCall(ctx, {
          method: 'conversations.list',
          params: {
            limit: clampPageSize(limit, { fallback: 100, max: 200 }),
            types: [...new Set(typeList)].join(','),
            cursor: typeof cursor === 'string' && cursor ? cursor : undefined,
          },
        })
        if (r.error || !r.data) return fail(r)
        const channels = (Array.isArray(r.data.channels) ? r.data.channels : [])
          .filter((channel): channel is Record<string, unknown> => Boolean(channel && typeof channel === 'object'))
          .map(c => ({ id: c.id, name: c.name, isChannel: c.is_channel, members: c.num_members }))
        const nextCursor = nextCursorOf(r.data)
        return { data: { channels, hasMore: nextCursor !== undefined, nextCursor } }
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
