import { afterEach, describe, expect, it } from 'bun:test'
import tiktokConnector from '@/services/connectors/tiktok'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

describe('TikTok publishing operations', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  const ctx: ConnectorContext = {
    auth: { type: 'bearer_token', accessToken: 'tt-secret-token', open_id: 'user-open-id' } as ConnectorContext['auth'],
    env: {},
  }

  it('initializes URL-pull video publishing with explicit privacy and interaction controls', async () => {
    let requested = ''
    let requestBody: Record<string, unknown> = {}
    let authorization = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requested = String(input)
      authorization = new Headers(init?.headers).get('authorization') || ''
      requestBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ data: { publish_id: 'publish-123', upload_url: 'https://upload.example.test/x' } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const result = await tiktokConnector.operations.publish_video.execute(ctx, {
      video_url: 'https://cdn.example.test/video.mp4',
      title: 'Product launch',
      privacy_level: 'PUBLIC_TO_EVERYONE',
      disable_comment: true,
    })
    expect(requested).toContain('/v2/post/publish/video/init/')
    expect(authorization).toBe('Bearer tt-secret-token')
    expect(requestBody).toMatchObject({
      post_info: { title: 'Product launch', privacy_level: 'PUBLIC_TO_EVERYONE', disable_comment: true },
      source_info: { source: 'PULL_FROM_URL', video_url: 'https://cdn.example.test/video.mp4' },
    })
    expect(result.data).toMatchObject({ publish_id: 'publish-123', status: 'processing' })
    expect(JSON.stringify(result.data)).not.toContain('tt-secret-token')
  })

  it('checks publish status and rejects unsafe or unsupported publish inputs', async () => {
    let requested = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requested = String(input)
      return new Response(JSON.stringify({ data: { publish_id: 'publish-123', status: 'PUBLISH_COMPLETE' } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const status = await tiktokConnector.operations.get_publish_status.execute(ctx, { publish_id: 'publish-123' })
    expect(requested).toContain('/v2/post/publish/status/fetch/')
    expect(status.data).toMatchObject({ publish_id: 'publish-123', status: 'PUBLISH_COMPLETE' })

    const invalidUrl = await tiktokConnector.operations.publish_video.execute(ctx, { video_url: 'http://cdn.example.test/video.mp4' })
    const invalidPrivacy = await tiktokConnector.operations.publish_video.execute(ctx, {
      video_url: 'https://cdn.example.test/video.mp4',
      privacy_level: 'EVERYONE',
    })
    expect(invalidUrl.code).toBe('INVALID_INPUT')
    expect(invalidPrivacy.code).toBe('INVALID_INPUT')
  })

  it('exposes publishing modules as runtime-backed catalog operations', () => {
    const manifest = loadIntegrationManifest('tiktok')
    expect(manifest?.operations.filter(operation => ['publish_video', 'get_publish_status'].includes(operation.key)).every(operation => operation.runtimeAvailable === true)).toBe(true)
  })
})
