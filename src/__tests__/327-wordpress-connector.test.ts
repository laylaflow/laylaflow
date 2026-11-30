import { afterEach, describe, expect, test } from 'bun:test'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import wordpressConnector from '@/services/connectors/wordpress'
import { list } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

afterEach(() => setPublicHostFetchForTest(null))

const AUTH = { type: 'basic_auth' as const, username: 'editor', password: 'abcd efgh ijkl', baseUrl: 'https://blog.example.com' }
const ctx = (auth: Record<string, unknown> = AUTH): ConnectorContext => ({ auth: auth as ConnectorContext['auth'], env: {} })

interface Seen { url: string; method?: string; headers?: Record<string, string>; body?: string }
function respond(status: number, body: unknown): Seen[] {
  const seen: Seen[] = []
  setPublicHostFetchForTest(async (url, init) => {
    seen.push({ url: String(url), method: init?.method, headers: init?.headers as Record<string, string>, body: init?.body as string | undefined })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  })
  return seen
}
const run = (op: string, input: Record<string, unknown>, auth?: Record<string, unknown>) => wordpressConnector.operations[op].execute(ctx(auth), input)

describe('WordPress connector', () => {
  test('is in the catalog with a logo, a site URL field and basic auth', () => {
    const app = list().find(item => item.key === 'wordpress')!
    expect(app.logoUrl).toBe('/integrations/wordpress.svg')
    expect(app.authTypes).toEqual(['basic_auth'])
    expect(app.inputFields.map(field => field.name)).toContain('baseUrl')
    expect(app.operations.map(op => op.key).sort()).toEqual(Object.keys(wordpressConnector.operations).sort())
  })

  test('sends the Application Password as Basic auth to the site\'s REST API', async () => {
    const seen = respond(200, [{ id: 1 }])
    const result = await run('list_posts', { per_page: 5, status: 'publish' })
    expect(result.error).toBeUndefined()
    expect(seen[0].url).toStartWith('https://blog.example.com/wp-json/wp/v2/posts?')
    expect(seen[0].url).toContain('per_page=5')
    expect(seen[0].url).toContain('status=publish')
    expect(seen[0].headers?.Authorization).toBe('Basic ' + Buffer.from('editor:abcd efgh ijkl').toString('base64'))
    expect((result.data as { posts: unknown[] }).posts).toHaveLength(1)
  })

  test('a new post is a draft unless the status says publish', async () => {
    const seen = respond(201, { id: 9 })
    await run('create_post', { title: 'Hello', content: '<p>Hi</p>', unexpected: 'dropped' })
    expect(JSON.parse(seen[0].body!)).toEqual({ status: 'draft', title: 'Hello', content: '<p>Hi</p>' })
    await run('create_post', { title: 'Live', status: 'publish', categories: '3, 7' })
    expect(JSON.parse(seen[1].body!)).toEqual({ status: 'publish', title: 'Live', categories: [3, 7] })
  })

  test('bad input is refused before any request is made', async () => {
    const seen = respond(200, {})
    expect((await run('create_post', { content: 'x' })).error).toContain('title')
    expect((await run('create_post', { title: 't', status: 'deleted' })).error).toContain('status')
    expect((await run('create_post', { title: 't', categories: 'news' })).error).toContain('category IDs')
    expect((await run('update_post', { post_id: '12', })).error).toContain('at least one field')
    expect((await run('get_post', { post_id: '12/../users' })).error).toContain('post_id')
    expect((await run('reply_to_comment', { post_id: '1', comment_id: '2', content: '  ' })).error).toContain('content')
    expect(seen).toHaveLength(0)
  })

  test('a reply goes to the comments endpoint under the parent comment', async () => {
    const seen = respond(201, { id: 77 })
    await run('reply_to_comment', { post_id: '5', comment_id: '40', content: 'Thanks!' })
    expect(seen[0].url).toBe('https://blog.example.com/wp-json/wp/v2/comments')
    expect(JSON.parse(seen[0].body!)).toEqual({ post: 5, parent: 40, content: 'Thanks!' })
  })

  test('the site must be a public https address and both credentials are required', async () => {
    const seen = respond(200, {})
    expect((await run('get_user', {}, { ...AUTH, baseUrl: 'http://blog.example.com' })).error).toContain('site URL')
    expect((await run('get_user', {}, { ...AUTH, baseUrl: 'https://169.254.169.254' })).error).toContain('site URL')
    expect((await run('get_user', {}, { ...AUTH, password: '' })).error).toContain('Application Password')
    expect(seen).toHaveLength(0)
  })

  test('WordPress error messages are passed on with the status', async () => {
    respond(401, { code: 'incorrect_password', message: 'Invalid username or Application Password.' })
    const result = await run('get_user', {})
    expect(result.error).toBe('Invalid username or Application Password.')
  })
})
