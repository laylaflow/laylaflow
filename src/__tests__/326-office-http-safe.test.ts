import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { sendOfficeHttpRequest } from '@/services/virtual-office/office-node-engine'

// The Office HTTP step goes through safeFetch: private and metadata addresses are refused without a request,
// redirects are not followed, and a huge answer is not read in full.

const realFetch = globalThis.fetch
const calls: Array<{ url: string; init: RequestInit }> = []
let responder: (n: number) => Response = () => new Response('ok', { status: 200 })
afterAll(() => { globalThis.fetch = realFetch })
beforeEach(() => {
  calls.length = 0
  responder = () => new Response('ok', { status: 200 })
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return responder(calls.length)
  }) as typeof fetch
})

const config = (url: string, over: Record<string, unknown> = {}) => ({ url, method: 'GET' as const, headers: {}, timeoutMs: 2000, maxRetries: 2, ...over })

describe('addresses that must never be reached', () => {
  for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/admin', 'http://127.0.0.1:8080/', 'http://192.168.1.1/', 'http://localhost/x', 'https://metadata.google.internal/']) {
    test(`${url} is refused and nothing is sent`, async () => {
      const result = await sendOfficeHttpRequest(config(url), undefined)
      expect(result.ok).toBe(false)
      expect(calls).toHaveLength(0)
    })
  }
  test('a refused address is not retried', async () => {
    const result = await sendOfficeHttpRequest(config('http://10.0.0.5/', { maxRetries: 5 }), undefined)
    expect(result.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
  test('credentials in the URL and other schemes are refused', async () => {
    expect((await sendOfficeHttpRequest(config('https://user:pw@93.184.216.34/'), undefined)).ok).toBe(false)
    expect((await sendOfficeHttpRequest(config('file:///etc/passwd'), undefined)).ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
})

describe('public addresses', () => {
  test('a normal request works over plain http or https and never follows redirects', async () => {
    const result = await sendOfficeHttpRequest(config('https://93.184.216.34/items'), undefined)
    expect(result).toEqual({ ok: true, attempt: 1, status: 200, body: 'ok' })
    expect((calls[0].init as { redirect?: string }).redirect).toBe('manual')
    expect((await sendOfficeHttpRequest(config('http://93.184.216.34/items'), undefined)).ok).toBe(true)
  })

  test('a redirect is reported as the answer, not followed, and not retried', async () => {
    responder = () => new Response('', { status: 302, headers: { location: 'http://169.254.169.254/' } })
    const result = await sendOfficeHttpRequest(config('https://93.184.216.34/'), undefined)
    expect(result.ok).toBe(false)
    expect((result as { error: string }).error).toContain('302')
    expect(calls).toHaveLength(1)
  })

  test('server errors are retried, client errors are not', async () => {
    responder = n => new Response('busy', { status: n < 3 ? 503 : 200 })
    const recovered = await sendOfficeHttpRequest(config('https://93.184.216.34/'), undefined)
    expect(recovered).toMatchObject({ ok: true, attempt: 3 })
    calls.length = 0
    responder = () => new Response('nope', { status: 404 })
    expect((await sendOfficeHttpRequest(config('https://93.184.216.34/'), undefined)).ok).toBe(false)
    expect(calls).toHaveLength(1)
  })

  test('only the start of a huge answer is read', async () => {
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(64 * 1024).fill(97)); if (pulled > 500) controller.close() },
    })
    responder = () => new Response(stream, { status: 200 })
    const result = await sendOfficeHttpRequest(config('https://93.184.216.34/'), undefined)
    expect(result.ok).toBe(true)
    expect((result as { body: string }).body.length).toBe(2000)
    expect(pulled).toBeLessThan(10)
  })

  test('POST sends its body; GET does not', async () => {
    await sendOfficeHttpRequest(config('https://93.184.216.34/', { method: 'POST' }), '{"a":1}')
    await sendOfficeHttpRequest(config('https://93.184.216.34/'), '{"a":1}')
    expect(calls[0].init.body).toBe('{"a":1}')
    expect(calls[1].init.body).toBeUndefined()
  })
})
