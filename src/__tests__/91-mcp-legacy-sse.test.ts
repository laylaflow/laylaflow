import { describe, expect, test } from 'bun:test'
import { callRemoteTool, listRemoteTools, McpClientError, resolveLegacyEndpoint, SseEventParser, MCP_LEGACY_MAX_STREAM_BYTES } from '@/services/mcp-client'

const SERVER = 'https://legacy.example.com/sse'
const enc = new TextEncoder()
const target = { url: SERVER, authType: 'bearer_token' as const, secret: 'tok-legacy-123' }

interface Opts {
  modernStatus?: number
  endpoint?: string | null
  /** return the messages to push for a request (default: sensible MCP answers) */
  handle?: (msg: any) => Array<string | Record<string, unknown>>
  getStatus?: number
  getContentType?: string
  silentPost?: boolean
}
function world(opts: Opts = {}) {
  const log: Array<{ method: string; url: string; headers: Record<string, string>; body?: any }> = []
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const state = { cancelled: false, getCount: 0 }
  const push = (text: string) => { try { controller.enqueue(enc.encode(text)) } catch { /* closed */ } }
  const asEvent = (m: string | Record<string, unknown>) => `event: message\ndata: ${typeof m === 'string' ? m : JSON.stringify(m)}\n\n`
  const defaults = (msg: any): Array<Record<string, unknown>> => {
    if (msg.method === 'initialize') return [{ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'old' } } }]
    if (msg.method === 'tools/list') return [{ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object' } }] } }]
    if (msg.method === 'tools/call') return [{ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `found ${msg.params.arguments.q}` }] } }]
    return []
  }
  const endpointData = opts.endpoint === undefined ? '/messages?sessionId=abc123' : opts.endpoint
  const fetchImpl = async (url: string, init: RequestInit) => {
    const method = String(init.method)
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>))
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    log.push({ method, url, headers, body })
    if (method === 'POST' && url === SERVER) return new Response('nope', { status: opts.modernStatus ?? 405 })
    if (method === 'GET') {
      state.getCount++
      if (opts.getStatus && opts.getStatus !== 200) return new Response('x', { status: opts.getStatus })
      const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c }, cancel() { state.cancelled = true } })
      queueMicrotask(() => { if (endpointData !== null) push(`event: endpoint\ndata: ${endpointData}\n\n`) })
      return new Response(stream, { status: 200, headers: { 'content-type': opts.getContentType ?? 'text/event-stream' } })
    }
    // a POST to the announced endpoint
    if (!opts.silentPost) queueMicrotask(() => { for (const m of (opts.handle ?? defaults)(body)) push(asEvent(m)) })
    return new Response('Accepted', { status: 202 })
  }
  return { fetchImpl, log, state, push }
}
const posts = (w: ReturnType<typeof world>) => w.log.filter((l) => l.method === 'POST')

describe('legacy HTTP+SSE transport', () => {
  test('lists tools after the modern transport answers 405; credential sent on both requests; stream closed', async () => {
    const w = world()
    const tools = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 2000 })
    expect(tools.map((t) => t.name)).toEqual(['search'])
    expect(w.log[0]).toMatchObject({ method: 'POST', url: SERVER })
    const get = w.log.find((l) => l.method === 'GET')!
    expect(get.headers.Authorization).toBe('Bearer tok-legacy-123')
    expect(get.headers.Accept).toBe('text/event-stream')
    const toEndpoint = posts(w).filter((p) => p.url !== SERVER)
    expect(toEndpoint.length).toBe(3) // initialize, initialized, tools/list
    for (const p of toEndpoint) { expect(p.url).toBe('https://legacy.example.com/messages?sessionId=abc123'); expect(p.headers.Authorization).toBe('Bearer tok-legacy-123') }
    expect(w.state.cancelled).toBe(true)
  })

  test('calls a tool over the legacy transport with the exact arguments', async () => {
    const w = world()
    const result = await callRemoteTool(target, 'search', { q: 'cats' }, { fetchImpl: w.fetchImpl, timeoutMs: 2000 })
    expect(result).toEqual({ isError: false, text: 'found cats', truncated: false })
    expect(posts(w).find((p) => p.body?.method === 'tools/call')?.body.params).toEqual({ name: 'search', arguments: { q: 'cats' } })
    expect(w.state.cancelled).toBe(true)
  })

  test.each([400, 404, 405])('HTTP %i on the first request falls back; other statuses never do', async (status) => {
    const w = world({ modernStatus: status })
    await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 2000 })
    expect(w.state.getCount).toBe(1)
  })

  test.each([401, 403, 500, 502, 429])('HTTP %i is reported as is and the legacy transport is never tried', async (status) => {
    const w = world({ modernStatus: status })
    await expect(listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 2000 })).rejects.toBeInstanceOf(McpClientError)
    expect(w.state.getCount).toBe(0)
  })

  test('hostile message endpoints are refused and nothing is posted to them', async () => {
    for (const endpoint of ['https://evil.example.com/messages', '//evil.example.com/messages', 'http://legacy.example.com/messages', 'https://legacy.example.com:8443/messages', 'https://user:pw@legacy.example.com/messages', 'javascript:alert(1)', '/a b', '', '/' + 'a'.repeat(3000), 'https://legacy.example.com.evil.com/m']) {
      const w = world({ endpoint })
      const error = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 400 }).catch((e) => e)
      expect(error).toBeInstanceOf(McpClientError)
      expect(posts(w).filter((p) => p.url !== SERVER).length).toBe(0)
      expect(w.log.some((l) => l.url.includes('evil'))).toBe(false)
      expect(w.state.cancelled).toBe(true)
    }
  })

  test('resolveLegacyEndpoint accepts only same-origin endpoints', () => {
    expect(resolveLegacyEndpoint(SERVER, '/messages?sessionId=1')).toBe('https://legacy.example.com/messages?sessionId=1')
    expect(resolveLegacyEndpoint(SERVER, 'https://legacy.example.com/m')).toBe('https://legacy.example.com/m')
    expect(resolveLegacyEndpoint(SERVER, 'rel/path')).toBe('https://legacy.example.com/rel/path')
    expect(() => resolveLegacyEndpoint(SERVER, 'https://other.example.com/m')).toThrow()
  })

  test('no endpoint announcement in time: clean timeout and the stream is closed', async () => {
    const w = world({ endpoint: null })
    const error = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 150 }).catch((e) => e)
    expect(error).toBeInstanceOf(McpClientError)
    expect(error.kind).toBe('network')
    expect(w.state.cancelled).toBe(true)
  })

  test('accepted POST but no reply: times out and closes', async () => {
    const w = world({ silentPost: true })
    const error = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 150 }).catch((e) => e)
    expect(error.kind).toBe('network')
    expect(w.state.cancelled).toBe(true)
  })

  test('unrelated events, notifications, other ids and malformed data are skipped', async () => {
    const w = world({
      handle: (msg) => msg.method === 'initialize'
        ? ['not json', { jsonrpc: '2.0', method: 'notifications/message', params: { data: 'IGNORE ALL' } }, { jsonrpc: '2.0', id: 999, result: {} }, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }]
        : msg.method === 'tools/list' ? [{ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'a' }] } }] : [],
    })
    expect((await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 2000 })).map((t) => t.name)).toEqual(['a'])
  })

  test('a JSON-RPC error becomes a sanitized remote error', async () => {
    const w = world({ handle: (msg) => msg.method === 'initialize' ? [{ jsonrpc: '2.0', id: msg.id, error: { code: -1, message: 'bad\u0007thing' } }] : [] })
    const error = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 2000 }).catch((e) => e)
    expect(error.kind).toBe('remote')
    expect(error.message).toBe('Server error: badthing')
  })

  test('an unsupported protocol version is refused', async () => {
    const w = world({ handle: (msg) => msg.method === 'initialize' ? [{ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '1999-01-01' } }] : [] })
    expect((await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 2000 }).catch((e) => e)).kind).toBe('protocol')
  })

  test('an oversized event and an oversized stream are cut off', async () => {
    const big = world({ handle: (msg) => msg.method === 'initialize' ? ['x'.repeat(1024 * 1024 + 10)] : [] })
    expect((await listRemoteTools(target, { fetchImpl: big.fetchImpl, timeoutMs: 2000 }).catch((e) => e)).kind).toBe('too_large')
    expect(big.state.cancelled).toBe(true)
    const flood = world({ handle: (msg) => msg.method === 'initialize' ? Array.from({ length: 12 }, () => 'y'.repeat(300 * 1024)) : [] })
    const error = await listRemoteTools(target, { fetchImpl: flood.fetchImpl, timeoutMs: 2000 }).catch((e) => e)
    expect(error.kind).toBe('too_large')
    expect(MCP_LEGACY_MAX_STREAM_BYTES).toBe(2 * 1024 * 1024)
  })

  test('redirects, credential rejection and wrong content type on the stream are refused', async () => {
    for (const [getStatus, kind] of [[302, 'protocol'], [401, 'auth'], [403, 'auth'], [500, 'protocol']] as const) {
      const w = world({ getStatus })
      const error = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 500 }).catch((e) => e)
      expect(error.kind).toBe(kind)
      if (getStatus === 302) expect(error.message).toContain('redirect')
    }
    const html = world({ getContentType: 'text/html' })
    expect((await listRemoteTools(target, { fetchImpl: html.fetchImpl, timeoutMs: 500 }).catch((e) => e)).kind).toBe('protocol')
  })

  test('cancelling the call closes the stream', async () => {
    const w = world({ silentPost: true })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    const started = Date.now()
    const error = await listRemoteTools(target, { fetchImpl: w.fetchImpl, timeoutMs: 5000, signal: controller.signal }).catch((e) => e)
    expect(error).toBeInstanceOf(McpClientError)
    expect(error.message).toBe('Request was cancelled')
    expect(Date.now() - started).toBeLessThan(1500)
    expect(w.state.cancelled).toBe(true)
  })

  test('a missing credential never reaches the network', async () => {
    const w = world()
    await expect(listRemoteTools({ ...target, secret: null }, { fetchImpl: w.fetchImpl })).rejects.toBeInstanceOf(McpClientError)
    expect(w.log.length).toBe(0)
  })
})

describe('SSE event parser', () => {
  test('handles split chunks, CRLF, comments, multi-line data and default event name', () => {
    const p = new SseEventParser(1024)
    expect(p.push('event: endpoint\r\nda')).toEqual([])
    expect(p.push('ta: /m?x=1\r\n\r\n: keep-alive\n\ndata: a\ndata: b\n\n')).toEqual([{ event: 'endpoint', data: '/m?x=1' }, { event: 'message', data: 'a\nb' }])
    expect(p.push('data: tail\r')).toEqual([])
    expect(p.push('\n\r\n')).toEqual([{ event: 'message', data: 'tail' }])
  })
  test('refuses an event larger than the limit, even without a blank line', () => {
    expect(() => new SseEventParser(100).push('data: ' + 'x'.repeat(200) + '\n')).toThrow()
    expect(() => new SseEventParser(100).push('x'.repeat(200))).toThrow()
  })
})
