import { afterEach, describe, expect, it } from 'bun:test'
import facebookPagesConnector from '@/services/connectors/facebook-pages'
import { listConnectors } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'
import { GRAPH_VERSION } from '@/services/meta-oauth'

describe('Facebook Pages connector', () => {
  it('uses the same supported Graph API version as Meta OAuth', () => {
    expect(GRAPH_VERSION).toBe('v25.0')
  })

  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  const context = (auth: Record<string, unknown> = { accessToken: 'page-token', page_id: '123456789012345' }): ConnectorContext => ({
    auth: auth as ConnectorContext['auth'],
    env: {},
  })

  it('is registered in the shared connector runtime', () => {
    expect(listConnectors().some(connector => connector.key === 'facebook_pages')).toBe(true)
    expect(Object.keys(facebookPagesConnector.operations).sort()).toEqual([
      'create_comment', 'create_post', 'create_post_with_photos', 'delete_comment', 'delete_photo', 'delete_post', 'delete_video',
      'edit_comment', 'edit_post', 'get_comment', 'get_page', 'get_photo', 'get_post', 'get_post_reactions', 'get_video',
      'like_post', 'list_comments', 'list_photos', 'list_posts', 'list_videos', 'publish_reel', 'reply_to_comment',
      'unlike_post', 'update_page', 'update_video', 'upload_photo', 'upload_video',
    ])
    const manifest = loadIntegrationManifest('facebook_pages')
    expect(manifest?.category).toBe('social')
    expect(manifest?.operations.every(operation => operation.runtimeAvailable === true)).toBe(true)
  })

  it('reads page posts using the page configured on the credential', async () => {
    let requested = ''
    let authorization = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requested = String(input)
      authorization = new Headers(init?.headers).get('authorization') || ''
      return new Response(JSON.stringify({ data: [{ id: '123_456', message: 'Hello' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const result = await facebookPagesConnector.operations.list_posts.execute(context(), { limit: 25 })
    expect(requested).toContain('/123456789012345/posts?')
    expect(requested).toContain('limit=25')
    expect(requested).not.toContain('page-token')
    expect(authorization).toBe('Bearer page-token')
    expect(result.data).toMatchObject({ posts: [{ id: '123_456', message: 'Hello' }] })
    expect(JSON.stringify(result.data)).not.toContain('page-token')
  })

  it('publishes a post with a URL-encoded form body', async () => {
    let requestBody = ''
    let requested = ''
    let authorization = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requested = String(input)
      requestBody = String(init?.body || '')
      authorization = new Headers(init?.headers).get('authorization') || ''
      return new Response(JSON.stringify({ id: '123_789' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const result = await facebookPagesConnector.operations.create_post.execute(context(), {
      message: 'New product: 50% off & free delivery',
      link: 'https://example.com/product',
    })
    expect(requested).toContain('/123456789012345/feed')
    expect(authorization).toBe('Bearer page-token')
    expect(requestBody).not.toContain('access_token')
    expect(requestBody).toContain('message=New+product%3A+50%25+off+%26+free+delivery')
    expect(requestBody).toContain('link=https%3A%2F%2Fexample.com%2Fproduct')
    expect(result.data).toEqual({ id: '123_789', post: { id: '123_789' } })
  })

  it('rejects malformed writes and missing page configuration before network access', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const missingPage = await facebookPagesConnector.operations.create_post.execute(
      context({ accessToken: 'page-token' }),
      { message: 'Hello' },
    )
    expect(missingPage.code).toBe('INVALID_INPUT')

    const unsafeLink = await facebookPagesConnector.operations.create_post.execute(context(), {
      message: 'Hello',
      link: 'javascript:alert(1)',
    })
    expect(unsafeLink.code).toBe('INVALID_INPUT')
    expect(calls).toBe(0)
  })

  it('returns typed provider failure metadata for Graph API errors', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: { message: 'Missing permission', type: 'OAuthException', code: 200 },
    }), { status: 403, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch

    const result = await facebookPagesConnector.operations.get_page.execute(context(), {})
    expect(result.error).toBe('Missing permission')
    expect(result.status).toBe(403)
  })
})
