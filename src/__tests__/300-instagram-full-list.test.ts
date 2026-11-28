import { afterEach, describe, expect, it } from 'bun:test'
import instagram from '@/services/connectors/instagram'
import { CONTAINER_POLL } from '@/services/connectors/instagram-extended'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { groupOperations } from '@/lib/operation-groups'
import { isReadOperationKey } from '@/lib/write-operations'
import { META_SCOPES } from '@/services/meta-oauth'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (): ConnectorContext => ({ auth: { accessToken: 'tok', instagram_account_id: '17841400000000000' } as unknown as ConnectorContext['auth'], env: {} })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const op = (key: string) => instagram.operations[key]

describe('Instagram stays its own app with a full operation list', () => {
  const originalFetch = globalThis.fetch
  const originalPoll = { ...CONTAINER_POLL }
  afterEach(() => { globalThis.fetch = originalFetch; Object.assign(CONTAINER_POLL, originalPoll) })

  it('catalog matches the runtime, grouped, and is separate from Facebook', () => {
    const manifest = loadIntegrationManifest('instagram')!
    expect(manifest.operations.map(o => o.key).sort()).toEqual(Object.keys(instagram.operations).sort())
    expect(manifest.operations.every(o => o.runtimeAvailable === true && o.group)).toBe(true)
    expect(groupOperations(manifest.operations).map(g => g.group)).toEqual(['Media', 'Comments', 'Messages', 'Insights', 'Account'])
    expect(manifest.key).toBe('instagram')
    expect(loadIntegrationManifest('facebook_pages')!.operations.some(o => o.key === 'publish_reel')).toBe(true) // Facebook keeps its own
    expect(Object.keys(instagram.operations).every(k => !k.startsWith('facebook'))).toBe(true)
    expect(META_SCOPES.instagram).toEqual(expect.arrayContaining(['instagram_manage_messages', 'instagram_manage_insights']))
  })

  it('never treats a changing operation as a read', () => {
    for (const k of ['publish_photo', 'publish_reel', 'hide_comment', 'unhide_comment', 'set_comments_enabled', 'send_message', 'send_private_reply', 'delete_comment', 'create_comment']) expect(isReadOperationKey(k)).toBe(false)
    for (const k of ['get_comment', 'list_replies', 'list_stories', 'list_mentions', 'get_media_insights', 'get_account_insights', 'get_publishing_limit']) expect(isReadOperationKey(k)).toBe(true)
  })

  it('publishes a photo in two calls with the token in the header only', async () => {
    const calls: Array<{ url: string; body: string; auth: string }> = []
    globalThis.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(i), body: String(init?.body), auth: (init?.headers as Record<string, string>).Authorization }); return json({ id: calls.length === 1 ? '9001' : '9002' }) }) as unknown as typeof fetch
    const r = await op('publish_photo').execute(ctx(), { image_url: 'https://cdn.example/a.jpg', caption: 'New' })
    expect(calls[0].url).toContain('/17841400000000000/media')
    expect(calls[0].body).toContain('image_url=')
    expect(calls[1].url).toContain('/media_publish')
    expect(calls[1].body).toContain('creation_id=9001')
    expect(calls.every(c => c.auth === 'Bearer tok' && !c.url.includes('tok') && !c.body.includes('tok'))).toBe(true)
    expect(r.data).toEqual({ id: '9002', published: true })
  })

  it('waits for a Reel to finish processing before publishing', async () => {
    CONTAINER_POLL.intervalMs = 1
    const seen: string[] = []; let polls = 0
    globalThis.fetch = (async (i: RequestInfo | URL) => {
      const u = String(i); seen.push(u)
      if (u.includes('status_code')) return json({ status_code: ++polls < 3 ? 'IN_PROGRESS' : 'FINISHED' })
      return json({ id: u.includes('media_publish') ? '7002' : '7001' })
    }) as unknown as typeof fetch
    const r = await op('publish_reel').execute(ctx(), { video_url: 'https://cdn.example/r.mp4' })
    expect(polls).toBe(3)
    expect(seen[seen.length - 1]).toContain('media_publish')
    expect(r.data).toEqual({ id: '7002', published: true })
  })

  it('stops with a clear error when processing fails or never ends', async () => {
    CONTAINER_POLL.intervalMs = 1; CONTAINER_POLL.attempts = 2
    globalThis.fetch = (async (i: RequestInfo | URL) => json(String(i).includes('status_code') ? { status_code: 'ERROR' } : { id: '7001' })) as unknown as typeof fetch
    expect((await op('publish_reel').execute(ctx(), { video_url: 'https://cdn.example/r.mp4' })).code).toBe('PROVIDER_REJECTED')
    globalThis.fetch = (async (i: RequestInfo | URL) => json(String(i).includes('status_code') ? { status_code: 'IN_PROGRESS' } : { id: '7001' })) as unknown as typeof fetch
    const slow = await op('publish_reel').execute(ctx(), { video_url: 'https://cdn.example/r.mp4' })
    expect(slow.code).toBe('PROVIDER_PROCESSING')
    expect(slow.retryable).toBe(true)
  })

  it('builds a carousel from child containers', async () => {
    const bodies: string[] = []; let n = 0
    globalThis.fetch = (async (_i: RequestInfo | URL, init?: RequestInit) => { bodies.push(String(init?.body)); return json({ id: `80${++n}` }) }) as unknown as typeof fetch
    const r = await op('publish_carousel').execute(ctx(), { image_urls: 'https://a.example/1.jpg\nhttps://a.example/2.jpg', caption: 'Set' })
    expect(bodies[0]).toContain('is_carousel_item=true')
    expect(decodeURIComponent(bodies[2])).toContain('media_type=CAROUSEL')
    expect(decodeURIComponent(bodies[2])).toContain('children=801,802')
    expect(bodies[3]).toContain('creation_id=803')
    expect(r.data).toEqual({ id: '804', published: true })
  })

  it('hides, deletes and toggles comments with the right Graph calls', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (_i: RequestInfo | URL, init?: RequestInit) => { calls.push(String(init?.body)); return json({ success: true }) }) as unknown as typeof fetch
    expect((await op('hide_comment').execute(ctx(), { comment_id: '1789000001' })).data).toEqual({ id: '1789000001', hidden: true })
    await op('delete_comment').execute(ctx(), { comment_id: '1789000001' })
    await op('set_comments_enabled').execute(ctx(), { media_id: '1789000002', enabled: 'false' })
    expect(calls[0]).toContain('hide=true')
    expect(calls[1]).toContain('method=delete')
    expect(calls[2]).toContain('comment_enabled=false')
  })

  it('sends direct messages and private replies as JSON', async () => {
    const calls: Array<{ url: string; body: unknown }> = []
    globalThis.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(i), body: JSON.parse(String(init?.body)) }); return json({ recipient_id: '555000111', message_id: 'mid.1' }) }) as unknown as typeof fetch
    await op('send_private_reply').execute(ctx(), { comment_id: '1789000001', text: 'Check your DM' })
    await op('send_message').execute(ctx(), { recipient_id: '555000111', text: 'Hello' })
    expect(calls[0].url).toContain('/17841400000000000/messages')
    expect(calls[0].body).toEqual({ recipient: { comment_id: '1789000001' }, message: { text: 'Check your DM' } })
    expect(calls[1].body).toEqual({ recipient: { id: '555000111' }, message: { text: 'Hello' } })
  })

  it('flattens insights', async () => {
    globalThis.fetch = (async () => json({ data: [{ name: 'reach', values: [{ value: 120 }] }, { name: 'likes', values: [{ value: 9 }] }] })) as unknown as typeof fetch
    expect((await op('get_media_insights').execute(ctx(), { media_id: '1789000002' })).data).toEqual({ media_id: '1789000002', insights: { reach: 120, likes: 9 } })
  })

  it('rejects bad input without calling Instagram', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return json({}) }) as unknown as typeof fetch
    for (const [k, input] of [
      ['publish_photo', { image_url: 'http://x.example/a.jpg' }], ['publish_reel', { video_url: '' }], ['publish_story', {}],
      ['publish_story', { image_url: 'https://a.example/a.jpg', video_url: 'https://a.example/a.mp4' }], ['publish_carousel', { image_urls: 'https://a.example/1.jpg' }],
      ['delete_comment', { comment_id: '../me' }], ['set_comments_enabled', { media_id: '1789000002', enabled: 'maybe' }],
      ['get_media_insights', { media_id: '1789000002', metrics: 'reach;drop' }], ['send_message', { recipient_id: 'x', text: 'hi' }], ['send_private_reply', { comment_id: '1789000001', text: '' }],
    ] as Array<[string, Record<string, unknown>]>) expect((await op(k).execute(ctx(), input)).code).toBe('INVALID_INPUT')
    expect((await op('publish_photo').execute({ auth: { accessToken: 'tok' } } as ConnectorContext, { image_url: 'https://a.example/a.jpg' })).code).toBe('INVALID_INPUT')
    expect(called).toBe(false)
  })
})
