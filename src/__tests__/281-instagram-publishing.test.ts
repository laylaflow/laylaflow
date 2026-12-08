import { afterEach, describe, expect, it } from 'bun:test'
import instagramConnector from '@/services/connectors/instagram'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

describe('Instagram publishing operations', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  const ctx: ConnectorContext = {
    auth: { type: 'bearer_token', accessToken: 'ig-page-token', instagram_account_id: '178900000000' } as ConnectorContext['auth'],
    env: {},
  }

  it('publishes an image as explicit container creation followed by publish', async () => {
    const requests: Array<{ url: string; method: string; body: string }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), method: String(init?.method || 'GET'), body: String(init?.body || '') })
      return new Response(JSON.stringify(requests.length === 1 ? { id: '179900000000001' } : { id: '180000000000002' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const container = await instagramConnector.operations.create_media_container.execute(ctx, {
      image_url: 'https://cdn.example.test/photo.jpg',
      caption: 'A new launch',
    })
    expect(container.data).toEqual({ creation_id: '179900000000001', status: 'created' })
    expect(requests[0].url).toContain('/178900000000/media')
    expect(requests[0].body).toContain('image_url=https%3A%2F%2Fcdn.example.test%2Fphoto.jpg')

    const published = await instagramConnector.operations.publish_media_container.execute(ctx, {
      creation_id: '179900000000001',
    })
    expect(published.data).toEqual({ id: '180000000000002', published: true })
    expect(requests[1].url).toContain('/178900000000/media_publish')
    expect(requests[1].body).toContain('creation_id=179900000000001')
  })

  it('replies to a comment and rejects unsafe image URLs before network access', async () => {
    let calls = 0
    let replyBody = ''
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      replyBody = String(init?.body || '')
      return new Response(JSON.stringify({ id: '181000000000003' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const reply = await instagramConnector.operations.reply_to_comment.execute(ctx, {
      comment_id: '178800000000004',
      message: 'Thanks for your comment!',
    })
    expect(reply.data).toEqual({ id: '181000000000003' })
    expect(replyBody).toContain('message=Thanks+for+your+comment%21')

    const invalid = await instagramConnector.operations.create_media_container.execute(ctx, {
      image_url: 'http://example.test/photo.jpg',
    })
    expect(invalid.code).toBe('INVALID_INPUT')
    expect(calls).toBe(1)
  })

  it('publishes the new operations as runtime-backed app modules', () => {
    const manifest = loadIntegrationManifest('instagram')
    expect(manifest?.operations.filter(operation => ['create_media_container', 'publish_media_container', 'reply_to_comment'].includes(operation.key)).every(operation => operation.runtimeAvailable === true)).toBe(true)
  })
})
