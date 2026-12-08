import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import https from 'node:https'
import { safeFetch } from '@/lib/safe-fetch'
import { PINNED_TEST_CERT, PINNED_TEST_KEY } from './fixtures/pinned-test-cert'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

describe('safeFetch connects to the validated IP, not the name', () => {
  // A rebinding resolver: public on the first answer, loopback afterwards. Pinning means the
  // second answer must never matter, because there is only ever one lookup.
  function rebindingResolver() {
    let calls = 0
    return {
      lookupFn: async () => (++calls === 1 ? [{ address: '93.184.216.34' }] : [{ address: '127.0.0.1' }]),
      calls: () => calls,
    }
  }
  function captureFetch() {
    const seen: Array<{ url: string; init: RequestInit & { tls?: Record<string, unknown> } }> = []
    globalThis.fetch = (async (url: string, init: RequestInit) => { seen.push({ url: String(url), init }); return new Response('ok') }) as unknown as typeof fetch
    return seen
  }

  it('sends the request to the checked IP with the original Host, and resolves only once', async () => {
    const resolver = rebindingResolver()
    const seen = captureFetch()
    await safeFetch('https://api.example.com/v1/items?q=1', { method: 'POST', body: '{}', headers: { 'x-trace': 't1' } }, { lookupFn: resolver.lookupFn })
    expect(resolver.calls()).toBe(1)
    expect(seen).toHaveLength(1)
    expect(new URL(seen[0].url).hostname).toBe('93.184.216.34')
    expect(new URL(seen[0].url).pathname + new URL(seen[0].url).search).toBe('/v1/items?q=1')
    const headers = new Headers(seen[0].init.headers)
    expect(headers.get('host')).toBe('api.example.com')
    expect(headers.get('x-trace')).toBe('t1')
    expect(seen[0].init.redirect).toBe('manual')
    expect(seen[0].init.tls?.serverName).toBe('api.example.com')
    expect(typeof seen[0].init.tls?.checkServerIdentity).toBe('function')
  })

  it('keeps a non-default port in the Host header and pins plain http the same way', async () => {
    const seen = captureFetch()
    await safeFetch('http://api.example.com:8080/x', {}, { allowHttp: true, lookupFn: async () => [{ address: '93.184.216.34' }] })
    expect(new URL(seen[0].url).port).toBe('8080')
    expect(new Headers(seen[0].init.headers).get('host')).toBe('api.example.com:8080')
    expect(seen[0].init.tls).toBeUndefined()
  })

  it('brackets IPv6 answers and prefers IPv4 when both exist', async () => {
    const seen = captureFetch()
    await safeFetch('https://v6.example.com/', {}, { lookupFn: async () => [{ address: '2606:4700:4700::1111' }] })
    expect(new URL(seen[0].url).hostname).toBe('[2606:4700:4700::1111]')
    await safeFetch('https://dual.example.com/', {}, { lookupFn: async () => [{ address: '2606:4700:4700::1111' }, { address: '93.184.216.34' }] })
    expect(new URL(seen[1].url).hostname).toBe('93.184.216.34')
  })

  it('refuses private or mixed answers and never calls fetch', async () => {
    const seen = captureFetch()
    for (const answers of [['127.0.0.1'], ['169.254.169.254'], ['93.184.216.34', '10.0.0.8'], ['fd00::1']]) {
      await expect(safeFetch('https://evil.example.com/', {}, { lookupFn: async () => answers.map((address) => ({ address })) })).rejects.toThrow(/private\/internal/)
    }
    expect(seen).toHaveLength(0)
  })

  it('does not look anything up for IP literals, and still blocks private literals', async () => {
    const seen = captureFetch()
    const lookupFn = async () => { throw new Error('no DNS expected') }
    await safeFetch('https://93.184.216.34/x', {}, { lookupFn })
    expect(seen[0].url).toBe('https://93.184.216.34/x')
    await expect(safeFetch('https://127.0.0.1/', {}, { lookupFn })).rejects.toThrow()
    expect(seen).toHaveLength(1)
  })
})

describe('safeFetch with a real TLS server (certificate is verified against the original hostname)', () => {
  let server: https.Server
  let port = 0
  const loopback = async () => [{ address: '127.0.0.1' }]
  const tls = { ca: PINNED_TEST_CERT }

  beforeAll(async () => {
    server = https.createServer({ key: PINNED_TEST_KEY, cert: PINNED_TEST_CERT }, (req, res) => {
      res.setHeader('x-seen-host', String(req.headers.host))
      res.end(`hello ${req.method} ${req.url}`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
  })
  afterAll(() => { server.close() })

  it('completes the request to the pinned IP with the original Host header', async () => {
    const res = await safeFetch(`https://pinned.test:${port}/path?a=1`, {}, { allowPrivate: true, lookupFn: loopback, tls })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-seen-host')).toBe(`pinned.test:${port}`)
    expect(await res.text()).toBe('hello GET /path?a=1')
  })

  it('rejects a certificate that does not match the requested hostname', async () => {
    await expect(safeFetch(`https://other.test:${port}/`, {}, { allowPrivate: true, lookupFn: loopback, tls })).rejects.toThrow(/altnames/)
  })
})
