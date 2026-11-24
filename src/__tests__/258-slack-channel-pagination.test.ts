import { afterEach, describe, expect, it } from 'bun:test'
import slackConnector from '@/services/connectors/slack-extra'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function stubSlack(response: Record<string, unknown>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

const ctx = { auth: { type: 'oauth2' as const, botToken: 'xoxb-test' }, env: {} }

describe('Slack list_channels pagination', () => {
  it('returns nextCursor and sends it on the following page', async () => {
    const first = stubSlack({
      ok: true,
      channels: [{ id: 'C12345678', name: 'general', is_channel: true, num_members: 10 }],
      response_metadata: { next_cursor: 'cursor-1' },
    })
    const firstResult = await slackConnector.operations.list_channels.execute(ctx, { limit: 100 })
    expect(new URL(first[0].url).searchParams.get('limit')).toBe('100')
    expect(new URL(first[0].url).searchParams.get('types')).toBe('public_channel')
    expect(firstResult.data).toEqual({
      channels: [{ id: 'C12345678', name: 'general', isChannel: true, members: 10 }],
      hasMore: true,
      nextCursor: 'cursor-1',
    })

    const second = stubSlack({ ok: true, channels: [{ id: 'C87654321', name: 'private', is_channel: true }] })
    const secondResult = await slackConnector.operations.list_channels.execute(ctx, {
      limit: 100, types: 'public_channel,private_channel', cursor: 'cursor-1',
    })
    const url = new URL(second[0].url)
    expect(url.searchParams.get('cursor')).toBe('cursor-1')
    expect(url.searchParams.get('types')).toBe('public_channel,private_channel')
    expect(secondResult.data).toEqual({
      channels: [{ id: 'C87654321', name: 'private', isChannel: true, members: undefined }],
      hasMore: false,
      nextCursor: undefined,
    })
  })

  it('rejects unsupported channel types before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const result = await slackConnector.operations.list_channels.execute(ctx, { types: 'public_channel&cursor=attacker' })
    expect(result.error).toBe('types must be a comma-separated list of public_channel, private_channel, mpim, or im')
    expect(called).toBe(false)
  })

  it('encodes channel types as query parameters rather than interpolating raw input', async () => {
    const calls = stubSlack({ ok: true, channels: [] })
    await slackConnector.operations.list_channels.execute(ctx, { types: 'public_channel,private_channel' })
    expect(new URL(calls[0].url).searchParams.get('types')).toBe('public_channel,private_channel')
  })
})
