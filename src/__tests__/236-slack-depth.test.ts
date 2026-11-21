import { afterEach, describe, expect, it } from 'bun:test'
import slackExtra from '@/services/connectors/slack-extra'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseSlackMessages, slackErrorToPollError, slackTsNow } from '@/services/event-triggers/providers/slack'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (auth: Record<string, unknown> = { botToken: 'xoxb-test' }): ConnectorContext =>
  ({ auth: { type: 'api_key', ...auth } as ConnectorContext['auth'], env: {} })

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function fakeSlack(handler: (url: URL, init: RequestInit) => unknown, status = 200) {
  const calls: Array<{ url: URL; init: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url, init: init ?? {} })
    return new Response(JSON.stringify(handler(url, init ?? {})), { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}
const ops = slackExtra.operations
const run = (name: string, input: Record<string, unknown>, c = ctx()) => ops[name].execute(c, input)

describe('Slack operations', () => {
  it('registers the new operations', () => {
    expect(Object.keys(ops).sort()).toEqual(['add_reaction', 'delete_message', 'find_user_by_email', 'get_channel_history', 'list_channels', 'list_users', 'update_message'])
  })
  it('delete_message validates input before any request and calls chat.delete', async () => {
    const calls = fakeSlack(() => ({ ok: true, channel: 'C0123456789', ts: '1700000000.000100' }))
    expect((await run('delete_message', { channel: 'general', ts: '1700000000.000100' })).error).toContain('channel ID')
    expect((await run('delete_message', { channel: 'C0123456789', ts: 'nope' })).error).toContain('timestamp')
    expect(calls).toHaveLength(0)
    const r = await run('delete_message', { channel: 'C0123456789', ts: '1700000000.000100' })
    expect(r.data).toEqual({ channelId: 'C0123456789', messageId: '1700000000.000100', deleted: true })
    expect(calls[0].url.pathname).toBe('/api/chat.delete')
    expect(calls[0].init.method).toBe('POST')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ channel: 'C0123456789', ts: '1700000000.000100' })
  })
  it('add_reaction strips colons and validates the emoji name', async () => {
    const calls = fakeSlack(() => ({ ok: true }))
    expect((await run('add_reaction', { channel: 'C0123456789', ts: '1700000000.000100', name: 'bad name!' })).error).toContain('emoji name')
    const r = await run('add_reaction', { channel: 'C0123456789', ts: '1700000000.000100', name: ':white_check_mark:' })
    expect(r.data).toMatchObject({ reaction: 'white_check_mark', added: true })
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ channel: 'C0123456789', timestamp: '1700000000.000100', name: 'white_check_mark' })
  })
  it('turns a Slack { ok: false } answer with HTTP 200 into an error that names the reason', async () => {
    fakeSlack(() => ({ ok: false, error: 'message_not_found' }))
    const r = await run('delete_message', { channel: 'C0123456789', ts: '1700000000.000100' })
    expect(r.error).toBe('Slack API error: message_not_found')
  })
  it('get_channel_history sends query parameters, clamps the limit and maps messages', async () => {
    const calls = fakeSlack(() => ({ ok: true, messages: [{ ts: '1700000001.000000', text: 'hi', user: 'U1', secret: 'x' }], response_metadata: { next_cursor: 'abc' } }))
    const r = await run('get_channel_history', { channel: 'C0123456789', limit: 5000, oldest: '1700000000.000000' })
    expect(calls[0].url.searchParams.get('limit')).toBe('200')
    expect(calls[0].url.searchParams.get('oldest')).toBe('1700000000.000000')
    expect(r.data).toEqual({ messages: [{ ts: '1700000001.000000', text: 'hi', user: 'U1', botId: undefined, threadTs: undefined, replyCount: undefined, subtype: undefined }], hasMore: true, nextCursor: 'abc' })
    expect((await run('get_channel_history', { channel: 'C0123456789', oldest: 'yesterday' })).error).toContain('oldest')
  })
  it('list_users returns a public subset of each member', async () => {
    fakeSlack(() => ({ ok: true, members: [{ id: 'U1', name: 'ada', real_name: 'Ada', is_bot: false, token: 'leak', profile: { email: 'ada@example.com', display_name: 'ada' } }] }))
    const r = await run('list_users', {})
    const user = (r.data as { users: Array<Record<string, unknown>> }).users[0]
    expect(user).toMatchObject({ id: 'U1', email: 'ada@example.com', realName: 'Ada' })
    expect(JSON.stringify(r.data)).not.toContain('leak')
  })
  it('find_user_by_email validates the address and reports not found as found: false', async () => {
    const calls = fakeSlack(() => ({ ok: false, error: 'users_not_found' }))
    expect((await run('find_user_by_email', { email: 'not-an-email' })).error).toContain('valid email')
    expect(calls).toHaveLength(0)
    const r = await run('find_user_by_email', { email: 'a@example.com' })
    expect(r.error).toBe('Slack API error: users_not_found')
  })
  it('refuses to run without a token', async () => {
    const calls = fakeSlack(() => ({ ok: true }))
    expect((await run('list_users', {}, ctx({}))).error).toContain('token')
    expect(calls).toHaveLength(0)
  })
})

describe('Slack new-message trigger', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.slack!
  const config = { channelId: 'C0123456789' }
  it('is registered with its event', () => {
    expect(provider).toBeDefined()
    expect(INTEGRATION_EVENTS.slack).toBe('new_message')
  })
  it('validates its config', () => {
    expect(validateEventTriggerConfig('slack', { channelId: 'C0123456789' })).toEqual([])
    expect(validateEventTriggerConfig('slack', { channelId: 'general' }).length).toBe(1)
    expect(validateEventTriggerConfig('slack', { channelId: 'C0123456789', includeBots: 'yes' }).length).toBe(1)
  })
  it('baseline fetches nothing and starts the cursor at now', async () => {
    const calls = fakeSlack(() => ({ ok: true, messages: [] }))
    const r = await provider.poll(ctx(), config, null)
    expect(calls).toHaveLength(0)
    expect(r.events).toEqual([])
    expect(Math.abs(Number((r.nextCursor as { lastTs: string }).lastTs) - Date.now() / 1000)).toBeLessThan(5)
    expect(slackTsNow(new Date('2023-11-14T22:13:20.123Z'))).toBe('1700000000.123000')
  })
  it('delivers new human messages oldest first, skips system messages, bots and already-seen ones', async () => {
    const messages = [
      { ts: '1700000050.000000', text: 'newest', user: 'U1' },
      { ts: '1700000040.000000', subtype: 'channel_join', text: 'joined', user: 'U2' },
      { ts: '1700000030.000000', text: 'from a bot', bot_id: 'B1' },
      { ts: '1700000020.000000', text: 'middle', user: 'U1', files: [{ id: 'F1' }] },
      { ts: '1700000000.000000', text: 'already seen', user: 'U1' },
    ]
    const calls = fakeSlack(() => ({ ok: true, messages }))
    const r = await provider.poll(ctx(), config, { lastTs: '1700000000.000000' })
    expect(r.events.map(e => e.id)).toEqual(['1700000020.000000', '1700000050.000000'])
    expect(r.events[0].payload).toMatchObject({ text: 'middle', channel: 'C0123456789', fileCount: 1 })
    expect(r.nextCursor).toEqual({ lastTs: '1700000050.000000' })
    expect(calls[0].url.searchParams.get('oldest')).toBe('1700000000.000000')
    expect(JSON.stringify(r)).not.toContain('xoxb-test')
  })
  it('includes bot messages only when asked', async () => {
    fakeSlack(() => ({ ok: true, messages: [{ ts: '1700000030.000000', text: 'bot', bot_id: 'B1' }] }))
    expect((await provider.poll(ctx(), config, { lastTs: '1700000000.000000' })).events).toHaveLength(0)
    expect((await provider.poll(ctx(), { ...config, includeBots: true }, { lastTs: '1700000000.000000' })).events).toHaveLength(1)
  })
  it('moves the cursor past skipped system messages so they are not re-read', async () => {
    fakeSlack(() => ({ ok: true, messages: [{ ts: '1700000040.000000', subtype: 'channel_join', user: 'U2' }] }))
    const r = await provider.poll(ctx(), config, { lastTs: '1700000000.000000' })
    expect(r.events).toEqual([])
    expect(r.nextCursor).toEqual({ lastTs: '1700000040.000000' })
  })
  it('follows pages', async () => {
    let page = 0
    const calls = fakeSlack(() => (++page === 1
      ? { ok: true, messages: [{ ts: '1700000030.000000', text: 'b', user: 'U' }], has_more: true, response_metadata: { next_cursor: 'p2' } }
      : { ok: true, messages: [{ ts: '1700000010.000000', text: 'a', user: 'U' }], has_more: false }))
    const r = await provider.poll(ctx(), config, { lastTs: '1700000000.000000' })
    expect(r.events.map(e => e.id)).toEqual(['1700000010.000000', '1700000030.000000'])
    expect(calls[1].url.searchParams.get('cursor')).toBe('p2')
  })
  it('classifies failures: HTTP 200 with ok false, rate limits, bad config and a bad cursor', async () => {
    const bad = (error: string) => { fakeSlack(() => ({ ok: false, error })); return provider.poll(ctx(), config, { lastTs: '1700000000.000000' }) }
    await expect(bad('invalid_auth')).rejects.toMatchObject({ kind: 'auth' })
    await expect(bad('channel_not_found')).rejects.toMatchObject({ kind: 'permanent' })
    await expect(bad('not_in_channel')).rejects.toMatchObject({ kind: 'permanent' })
    await expect(bad('missing_scope')).rejects.toMatchObject({ kind: 'permanent' })
    await expect(bad('ratelimited')).rejects.toMatchObject({ kind: 'rate_limited' })
    await expect(bad('internal_error')).rejects.toMatchObject({ kind: 'server' })
    fakeSlack(() => ({}), 429)
    await expect(provider.poll(ctx(), config, { lastTs: '1700000000.000000' })).rejects.toMatchObject({ kind: 'rate_limited' })
    await expect(provider.poll(ctx(), { channelId: 'general' }, null)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx(), config, { lastTs: 'garbage' })).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({}), config, null)).rejects.toMatchObject({ kind: 'auth' })
    expect(slackErrorToPollError('whatever').kind).toBe('permanent')
  })
  it('parseSlackMessages truncates very long text', () => {
    const { events } = parseSlackMessages([{ ts: '1700000010.000000', text: 'x'.repeat(5000), user: 'U' }], 'C0123456789', { lastTs: '1700000000.000000' })
    expect(String(events[0].payload.text).length).toBe(4000)
  })
})
