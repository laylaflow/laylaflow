import { afterEach, describe, expect, test } from 'bun:test'
import cloudflareConnector from '@/services/connectors/cloudflare'
import { list } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const ZONE = 'a'.repeat(32)
const REC = 'b'.repeat(32)
const ctx = (apiKey = 'cf-token'): ConnectorContext => ({ auth: { type: 'api_key', apiKey } as ConnectorContext['auth'], env: {} })

interface Seen { url: string; method?: string; headers?: Record<string, string>; body?: string }
function respond(status: number, body: unknown): Seen[] {
  const seen: Seen[] = []
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method, headers: init?.headers as Record<string, string>, body: init?.body as string | undefined })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return seen
}
const run = (op: string, input: Record<string, unknown>, key?: string) => cloudflareConnector.operations[op].execute(ctx(key), input)

describe('Cloudflare connector', () => {
  test('is in the catalog with a logo and an API-key credential', () => {
    const app = list().find(item => item.key === 'cloudflare')!
    expect(app.logoUrl).toBe('/integrations/cloudflare.svg')
    expect(app.authTypes).toEqual(['api_key'])
    expect(app.operations.map(op => op.key).sort()).toEqual(Object.keys(cloudflareConnector.operations).sort())
  })

  test('lists zones with a bearer token and unwraps the result', async () => {
    const seen = respond(200, { success: true, result: [{ id: ZONE, name: 'example.com' }] })
    const result = await run('list_zones', { name: 'example.com', per_page: 500 })
    expect((result.data as any).zones[0].name).toBe('example.com')
    expect(seen[0].url).toContain('https://api.cloudflare.com/client/v4/zones?')
    expect(seen[0].url).toContain('per_page=50')
    expect(seen[0].headers?.Authorization).toBe('Bearer cf-token')
    expect((await run('list_zones', {}, '')).error).toContain('token is required')
  })

  test('validates ids and record fields before any request', async () => {
    const seen = respond(200, { success: true, result: {} })
    expect((await run('list_dns_records', { zone_id: '../evil' })).error).toContain('zone_id')
    expect((await run('create_dns_record', { zone_id: ZONE, type: 'ZZZ', name: 'a', content: 'b' })).error).toContain('type must be')
    expect((await run('create_dns_record', { zone_id: ZONE, type: 'A', name: 'a' })).error).toContain('required')
    expect((await run('create_dns_record', { zone_id: ZONE, type: 'A', name: 'a', content: '1.2.3.4', ttl: 5 })).error).toContain('ttl')
    expect((await run('update_dns_record', { zone_id: ZONE, record_id: REC })).error).toContain('at least one')
    expect((await run('delete_dns_record', { zone_id: ZONE, record_id: 'x' })).error).toContain('record_id')
    expect(seen).toHaveLength(0)
  })

  test('creates, updates and deletes records with the right verbs and only allowed fields', async () => {
    const seen = respond(200, { success: true, result: { id: REC } })
    await run('create_dns_record', { zone_id: ZONE, type: 'a', name: 'www', content: '1.2.3.4', ttl: 1, proxied: 'true', junk: 'x' })
    expect(seen[0].method).toBe('POST')
    expect(JSON.parse(seen[0].body!)).toEqual({ type: 'A', name: 'www', content: '1.2.3.4', ttl: 1, proxied: true })
    await run('update_dns_record', { zone_id: ZONE, record_id: REC, content: '5.6.7.8' })
    expect(seen[1].method).toBe('PATCH')
    expect(seen[1].url).toContain(`/zones/${ZONE}/dns_records/${REC}`)
    const deleted = await run('delete_dns_record', { zone_id: ZONE, record_id: REC })
    expect(seen[2].method).toBe('DELETE')
    expect((deleted.data as any).deleted).toBe(true)
  })

  test('purge needs explicit files or purge_everything, never both, and bounded', async () => {
    const seen = respond(200, { success: true, result: { id: ZONE } })
    expect((await run('delete_cached_files', { zone_id: ZONE })).error).toContain('purge_everything')
    expect((await run('delete_cached_files', { zone_id: ZONE, files: 'https://a.com/x', purge_everything: true })).error).toContain('not both')
    expect((await run('delete_cached_files', { zone_id: ZONE, files: 'ftp://a.com/x' })).error).toContain('full URL')
    expect((await run('delete_cached_files', { zone_id: ZONE, files: Array.from({ length: 31 }, (_, i) => `https://a.com/${i}`) })).error).toContain('30')
    expect(seen).toHaveLength(0)
    await run('delete_cached_files', { zone_id: ZONE, files: 'https://a.com/x.css\nhttps://a.com/y.js' })
    expect(JSON.parse(seen[0].body!)).toEqual({ files: ['https://a.com/x.css', 'https://a.com/y.js'] })
    await run('delete_cached_files', { zone_id: ZONE, purge_everything: true })
    expect(JSON.parse(seen[1].body!)).toEqual({ purge_everything: true })
  })

  test('surfaces Cloudflare error messages and classifies the status', async () => {
    respond(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] })
    const result = await run('list_zones', {})
    expect(result.error).toBe('Authentication error')
    expect(result.status).toBe(403)
    respond(200, { success: false, errors: [{ message: 'Record already exists.' }] })
    expect((await run('create_dns_record', { zone_id: ZONE, type: 'A', name: 'a', content: '1.2.3.4' })).error).toBe('Record already exists.')
  })

  test('testConnection is true only on a good response', async () => {
    respond(200, { success: true, result: [] })
    expect(await cloudflareConnector.testConnection!(ctx())).toBe(true)
    respond(401, { success: false })
    expect(await cloudflareConnector.testConnection!(ctx())).toBe(false)
    expect(await cloudflareConnector.testConnection!(ctx(''))).toBe(false)
  })
})
