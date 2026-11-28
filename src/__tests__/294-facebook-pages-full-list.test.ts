import { afterEach, describe, expect, it } from 'bun:test'
import pages from '@/services/connectors/facebook-pages'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { groupOperations } from '@/lib/operation-groups'
import { isReadOperationKey } from '@/lib/write-operations'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (): ConnectorContext => ({ auth: { accessToken: 'tok', page_id: '123456789' } as unknown as ConnectorContext['auth'], env: {} })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('Facebook Pages full operation list', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('catalog lists exactly what the runtime can run, under five headings', () => {
    const manifest = loadIntegrationManifest('facebook_pages')!
    expect(manifest.operations.map(o => o.key).sort()).toEqual(Object.keys(pages.operations).sort())
    expect(manifest.operations.every(o => o.runtimeAvailable === true && o.group)).toBe(true)
    expect(groupOperations(manifest.operations).map(g => g.group)).toEqual(['Posts', 'Videos', 'Photos', 'Comments', 'Page', 'Other'])
  })

  it('never treats a changing operation as a read', () => {
    for (const key of ['edit_post', 'like_post', 'unlike_post', 'edit_comment', 'publish_reel', 'reply_to_comment', 'delete_post', 'upload_video']) expect(isReadOperationKey(key)).toBe(false)
    for (const key of ['list_videos', 'get_video', 'get_post_reactions', 'list_photos', 'get_photo', 'get_comment']) expect(isReadOperationKey(key)).toBe(true)
  })

  it('groups only when asked and keeps order for ungrouped apps', () => {
    const ops = [{ key: 'a' }, { key: 'b' }] as Array<{ key: string; group?: string }>
    expect(groupOperations(ops)).toEqual([{ group: null, operations: ops }])
  })

  it('deletes with method=delete in the body, never the URL', async () => {
    let url = ''; let body = ''
    globalThis.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => { url = String(i); body = String(init?.body); return json({ success: true }) }) as unknown as typeof fetch
    const r = await pages.operations.delete_post.execute(ctx(), { post_id: '123_456' })
    expect(url).toContain('/123_456')
    expect(url).not.toContain('tok')
    expect(body).toContain('method=delete')
    expect(r.data).toEqual({ id: '123_456', deleted: true })
  })

  it('counts reactions from the summary', async () => {
    let url = ''
    globalThis.fetch = (async (i: RequestInfo | URL) => { url = String(i); return json({ data: [], summary: { total_count: 42 } }) }) as unknown as typeof fetch
    const r = await pages.operations.get_post_reactions.execute(ctx(), { post_id: '123_456' })
    expect(url).toContain('summary=total_count')
    expect(r.data).toEqual({ post_id: '123_456', total_count: 42 })
  })

  it('uploads each photo unpublished, then attaches them all to one post', async () => {
    const calls: Array<{ url: string; body: string }> = []
    let n = 0
    globalThis.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(i), body: String(init?.body) })
      return json(String(i).endsWith('/photos') ? { id: `90${++n}` } : { id: '123_999' })
    }) as unknown as typeof fetch
    const r = await pages.operations.create_post_with_photos.execute(ctx(), { message: 'New range', photo_urls: 'https://a.example/1.jpg\nhttps://a.example/2.jpg' })
    expect(calls).toHaveLength(3)
    expect(calls[0].body).toContain('published=false')
    expect(calls[2].url).toContain('/feed')
    expect(decodeURIComponent(calls[2].body)).toContain('attached_media[0]={"media_fbid":"901"}')
    expect(decodeURIComponent(calls[2].body)).toContain('attached_media[1]={"media_fbid":"902"}')
    expect(r.data).toEqual({ id: '123_999', photo_count: 2 })
  })

  it('publishes a reel in three steps: start, upload from the URL, finish', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    globalThis.fetch = (async (i: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(i), headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? '') })
      return json(String(i).includes('rupload') ? { success: true } : calls.length === 1 ? { video_id: '5550001' } : { success: true })
    }) as unknown as typeof fetch
    const r = await pages.operations.publish_reel.execute(ctx(), { file_url: 'https://cdn.example/r.mp4', description: 'Hi #sale' })
    expect(calls[0].body).toContain('upload_phase=start')
    expect(calls[1].url).toContain('rupload.facebook.com/video-upload/')
    expect(calls[1].url).toContain('5550001')
    expect(calls[1].headers.Authorization).toBe('OAuth tok')
    expect(calls[1].headers.file_url).toBe('https://cdn.example/r.mp4')
    expect(calls[2].body).toContain('upload_phase=finish')
    expect(calls[2].body).toContain('video_state=PUBLISHED')
    expect(r.data).toEqual({ video_id: '5550001', published: true })
  })

  it('rejects bad input without calling Facebook', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return json({}) }) as unknown as typeof fetch
    expect((await pages.operations.delete_post.execute(ctx(), { post_id: '../me' })).code).toBe('INVALID_INPUT')
    expect((await pages.operations.upload_video.execute(ctx(), { file_url: 'http://insecure.example/a.mp4' })).code).toBe('INVALID_INPUT')
    expect((await pages.operations.create_post_with_photos.execute(ctx(), { photo_urls: '' })).code).toBe('INVALID_INPUT')
    expect((await pages.operations.update_page.execute(ctx(), {})).code).toBe('INVALID_INPUT')
    expect((await pages.operations.update_page.execute(ctx(), { email: 'nope' })).code).toBe('INVALID_INPUT')
    expect(called).toBe(false)
  })
})
