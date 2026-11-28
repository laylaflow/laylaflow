import { afterEach, describe, expect, it } from 'bun:test'
import { get as getNodeExecutor } from '@/services/node-executor-registry'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

// A fetch that never answers, but rejects when its abort signal fires (as real fetch does).
function hangingFetch(): void {
  globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })) as unknown as typeof fetch
}

const run = (data: Record<string, unknown>, signal?: AbortSignal) =>
  getNodeExecutor('http_request')!.execute({
    node: { id: 'n1', type: 'http_request', data: { url: 'http://93.184.216.34/', method: 'GET', ...data } },
    context: {}, signal, executionId: 'exec-1',
  } as never)

describe('http_request node timeout setting', () => {
  it('aborts after the configured timeout even when the engine passes its own signal', async () => {
    hangingFetch()
    const engineSignal = new AbortController().signal
    const started = Date.now()
    await expect(run({ timeout: 150 }, engineSignal)).rejects.toThrow('aborted')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('still honors the engine signal when a timeout is configured', async () => {
    hangingFetch()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    const started = Date.now()
    await expect(run({ timeout: 60_000 }, controller.signal)).rejects.toThrow('aborted')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('does not impose a new default on nodes without a timeout (engine signal governs)', async () => {
    hangingFetch()
    const controller = new AbortController()
    const pending = run({}, controller.signal)
    const outcome = await Promise.race([pending.then(() => 'finished', () => 'rejected'), new Promise((r) => setTimeout(() => r('still-waiting'), 300))])
    expect(outcome).toBe('still-waiting')
    controller.abort()
    await pending.catch(() => undefined)
  })
})
