/**
 * Edge cases for the http_request node's outbound protections.
 *
 * The blocked-target cases return before any socket is opened. The redirect case stubs
 * globalThis.fetch and uses a public IP literal, so no DNS lookup or network request is made.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { createHttpRequestExecutor } from '@/services/node-executors/http'
import { claimingLedger } from './external-write-fixture'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const executor = createHttpRequestExecutor({ ledger: claimingLedger })

const run = (url: string, method = 'GET') =>
  executor.execute({
    node: { id: 'n1', type: 'http_request', data: { url, method } },
    context: {}, executionId: 'exec-ssrf', nodeExecutionId: 'nodeexec-ssrf',
  } as never)

describe('http_request blocks non-canonical and internal targets before sending', () => {
  const blocked: Array<[string, string]> = [
    ['decimal IPv4 loopback', 'http://2130706433/'],
    ['hex IPv4 loopback', 'http://0x7f000001/'],
    ['shortened IPv4 loopback', 'http://127.1/'],
    ['octal-style private address', 'http://0300.0250.0.1/'],
    ['uppercase localhost', 'HTTPS://LOCALHOST/'],
    ['localhost with trailing dot', 'http://localhost./'],
    ['Railway private DNS name', 'http://api.railway.internal:8080/health'],
    ['Railway private DNS name with trailing dot', 'http://api.railway.internal./health'],
    ['GCP metadata host', 'http://metadata.google.internal/computeMetadata/v1/'],
    ['AWS metadata IPv4-mapped IPv6 literal', 'http://[::ffff:a9fe:a9fe]/latest/meta-data/'],
    ['private IPv6 unique-local literal', 'http://[fd12::1]/'],
    ['credentials smuggled into a public-looking host', 'https://api.example.com@127.0.0.1/'],
    ['file scheme', 'file:///etc/passwd'],
    ['ftp scheme', 'ftp://example.com/file'],
  ]

  for (const [label, url] of blocked) {
    it(`blocks ${label}`, async () => {
      const out = await run(url)
      expect(out.error?.code).toBe('UNSAFE_URL')
      expect(out.error?.retryable).toBe(false)
    })
  }

  it('blocks the same targets for writes, and does not send them', async () => {
    let sent = 0
    globalThis.fetch = (async () => { sent++; return new Response('ok') }) as unknown as typeof fetch
    const out = await run('http://0x7f000001:8080/admin', 'DELETE')
    expect(out.error?.code).toBe('UNSAFE_URL')
    expect(sent).toBe(0)
  })
})

describe('http_request does not follow redirects', () => {
  it('returns HTTP_REDIRECT_BLOCKED for a read that gets a 302, without following it', async () => {
    const seen: string[] = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(String(input))
      expect(init?.redirect).toBe('manual')
      return new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/secret' } })
    }) as unknown as typeof fetch
    const out = await run('http://93.184.216.34/start')
    expect(out.error?.code).toBe('HTTP_REDIRECT_BLOCKED')
    expect(out.error?.retryable).toBe(false)
    expect(seen).toHaveLength(1)
  })

  it('reports PROVIDER_OUTCOME_UNKNOWN for a write that gets a redirect', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 307, headers: { location: 'http://10.0.0.5/' } })) as unknown as typeof fetch
    const out = await run('http://93.184.216.34/orders', 'POST')
    expect(out.error?.code).toBe('PROVIDER_OUTCOME_UNKNOWN')
  })
})
