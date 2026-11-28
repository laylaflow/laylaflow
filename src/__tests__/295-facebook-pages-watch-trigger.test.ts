import { afterEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { facebookPagesEventTriggerProvider, selectNewFacebookItems, readWatchKind, facebookTimeMs, type FacebookItem } from '@/services/event-triggers/providers/facebook-pages'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'

const item = (id: string, createdTime: string, over: Partial<FacebookItem> = {}): FacebookItem => ({ id, kind: 'posts', text: `t-${id}`, createdTime, url: '', postId: '', fromName: '', fromId: '', ...over })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ctx = (auth: Record<string, unknown> = { accessToken: 'tok', page_id: '123456789' }) => ({ auth, env: {} } as never)

describe('Facebook Pages watch trigger', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('parses Graph times and picks the watch kind safely', () => {
    expect(facebookTimeMs('2026-11-27T10:00:00+0000')).toBe(Date.parse('2026-11-27T10:00:00Z'))
    expect(readWatchKind({ watch: 'videos' })).toBe('videos')
    expect(readWatchKind({ watch: 'nonsense' })).toBe('posts')
    expect(readWatchKind({})).toBe('posts')
  })

  it('delivers only items newer than the cursor, oldest first, once', () => {
    const cursor = { lastTimestamp: '2026-11-27T10:00:00+0000', seenAtLast: ['a'] }
    const { events } = selectNewFacebookItems([
      item('c', '2026-11-27T10:05:00+0000'), item('a', '2026-11-27T10:00:00+0000'), item('old', '2026-11-27T09:00:00+0000'), item('b', '2026-11-27T10:00:00+0000'),
    ], cursor)
    expect(events.map(e => e.id)).toEqual(['b', 'c'])
    expect(events[1].cursor).toEqual({ lastTimestamp: '2026-11-27T10:05:00+0000', seenAtLast: ['c'] })
  })

  it('baseline fires nothing and calls nothing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return json({}) }) as unknown as typeof fetch
    const r = await facebookPagesEventTriggerProvider.poll(ctx(), { watch: 'posts' }, null)
    expect(r.events).toEqual([])
    expect(called).toBe(false)
  })

  it('reads new comments from the latest posts and never leaks the token', async () => {
    const urls: string[] = []; const headers: Array<Record<string, string>> = []
    globalThis.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(i)); headers.push((init?.headers ?? {}) as Record<string, string>)
      return String(i).includes('/comments')
        ? json({ data: [{ id: '1_c1', message: 'Price?', from: { name: 'Ana', id: '77' }, created_time: '2026-11-27T11:00:00+0000' }] })
        : json({ data: [{ id: '1_p1', permalink_url: 'https://facebook.com/p1' }] })
    }) as unknown as typeof fetch
    const r = await facebookPagesEventTriggerProvider.poll(ctx(), { watch: 'comments' }, { lastTimestamp: '2026-11-27T10:00:00+0000', seenAtLast: [] })
    expect(r.events).toHaveLength(1)
    expect(r.events[0].payload).toMatchObject({ id: '1_c1', kind: 'comments', text: 'Price?', postId: '1_p1', fromName: 'Ana', url: 'https://facebook.com/p1' })
    expect(JSON.stringify(r)).not.toContain('tok')
    expect(urls.every(u => !u.includes('tok'))).toBe(true)
    expect(headers[0].Authorization).toBe('Bearer tok')
  })

  it('lists videos and photos from the right edge', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (i: RequestInfo | URL) => { urls.push(String(i)); return json({ data: [] }) }) as unknown as typeof fetch
    const cur = { lastTimestamp: '2026-11-27T10:00:00+0000', seenAtLast: [] }
    await facebookPagesEventTriggerProvider.poll(ctx(), { watch: 'videos' }, cur)
    await facebookPagesEventTriggerProvider.poll(ctx(), { watch: 'photos' }, cur)
    expect(urls[0]).toContain('/123456789/videos?')
    expect(urls[1]).toContain('/123456789/photos?')
    expect(urls[1]).toContain('type=uploaded')
  })

  it('refuses a credential with no page id', async () => {
    await expect(facebookPagesEventTriggerProvider.poll(ctx({ accessToken: 'tok' }), {}, null)).rejects.toThrow('page_id')
  })

  it('is wired into the framework and the picker', () => {
    expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(o => o.id === 'facebook_pages' && o.event === 'new_item' && (o.defaultConfig as { watch: string }).watch === 'posts')).toBe(true)
    const types = readFileSync('src/services/event-triggers/types.ts', 'utf8')
    expect(types).toContain("facebook_pages: 'new_item'")
    const index = readFileSync('src/services/event-triggers/index.ts', 'utf8')
    expect(index).toContain('facebook_pages: facebookPagesEventTriggerProvider')
    expect(index).toContain("if (integration === 'facebook_pages') return { watch: 'posts' }")
  })
})
