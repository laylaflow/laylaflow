import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SandboxWorkerPool, sandboxWorkerEnabled, resetSharedSandboxPoolForTests, type SandboxJob } from '@/services/js-sandbox-pool'
import { runJsSandbox } from '@/services/js-sandbox'

// Real worker threads, fake worker scripts: this tests the pool (queueing, killing a stuck thread,
// recovering from a crash, falling back when the worker cannot start), not QuickJS itself.

let dir = ''
const job = (code: string, timeoutMs = 300): SandboxJob => ({ code, input: {}, timeoutMs, memoryLimitBytes: 1 << 20, maxOutputBytes: 1 << 20 })

const ECHO = `
const { parentPort } = require('node:worker_threads')
parentPort.on('message', async ({ id, params }) => {
  if (params.code === 'hang') { for (;;) {} }
  // return after exit: Bun 1.3.x keeps running the handler after process.exit() inside a worker, which would answer the job.
  if (params.code === 'crash') { process.exit(3); return }
  if (params.code.startsWith('slow:')) await new Promise(r => setTimeout(r, Number(params.code.slice(5))))
  parentPort.postMessage({ id, result: { ok: true, result: params.code, logs: [], durationMs: 1 } })
})`

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandbox-pool-'))
  writeFileSync(join(dir, 'echo.cjs'), ECHO)
  writeFileSync(join(dir, 'broken.cjs'), 'this is not javascript (((')
})
afterAll(() => { rmSync(dir, { recursive: true, force: true }); resetSharedSandboxPoolForTests() })

describe('sandbox worker pool', () => {
  it('runs a job on the worker and returns its result', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'echo.cjs') })
    const r = await pool.run(job('hello'))
    expect(r).toEqual({ ok: true, result: 'hello', logs: [], durationMs: 1 })
    pool.shutdown()
  })

  it('runs queued jobs one at a time, in order', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'echo.cjs') })
    const order: string[] = []
    const all = await Promise.all(['slow:60', 'slow:10', 'slow:1'].map(async (c) => { const r = await pool.run(job(c)); order.push(c); return r }))
    expect(order).toEqual(['slow:60', 'slow:10', 'slow:1'])
    expect(all.every((r) => r?.ok)).toBe(true)
    pool.shutdown()
  })

  it('kills a thread that ignores its deadline, reports a timeout, and still serves the next job', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'echo.cjs'), graceMs: 100 })
    const t0 = Date.now()
    const stuck = await pool.run(job('hang', 200))
    expect(Date.now() - t0).toBeLessThan(2_000)
    expect(stuck && !stuck.ok && stuck.kind).toBe('timeout')
    expect(stuck && !stuck.ok && stuck.message).toContain('200ms deadline')
    const after = await pool.run(job('still-alive'))
    expect(after && after.ok && after.result).toBe('still-alive')
    pool.shutdown()
  })

  it('the main thread keeps running while a job hangs', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'echo.cjs'), graceMs: 100 })
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 10)
    await pool.run(job('hang', 200))
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(10) // ~30 expected over ~300ms; an inline run would give 0
    pool.shutdown()
  })

  it('reports a crash as a failure, then recovers on a fresh thread', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'echo.cjs') })
    expect((await pool.run(job('warm-up')))?.ok).toBe(true) // prove the worker file is good first
    const crashed = await pool.run(job('crash'))
    expect(crashed && !crashed.ok && crashed.kind).toBe('runtime')
    expect(crashed && !crashed.ok && crashed.message).toContain('worker stopped')
    const after = await pool.run(job('recovered'))
    expect(after && after.ok && after.result).toBe('recovered')
    pool.shutdown()
  })

  it('returns null (run inline instead) when the worker file is missing', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'nope.cjs') })
    expect(await pool.run(job('x'))).toBeNull()
  })

  it('returns null when the worker cannot start, and stays inline during the cooldown', async () => {
    const t = 1_000
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'broken.cjs'), cooldownMs: 5_000 }, () => t)
    expect(await pool.run(job('x'))).toBeNull()
    const started = Date.now()
    expect(await pool.run(job('y'))).toBeNull() // cooldown: answers immediately, no new thread
    expect(Date.now() - started).toBeLessThan(50)
    pool.shutdown()
  })

  it('refuses new work instead of queueing without limit', async () => {
    const pool = new SandboxWorkerPool({ workerFile: join(dir, 'echo.cjs'), maxQueue: 1 })
    const running = pool.run(job('slow:80'))
    const queued = pool.run(job('queued'))
    const refused = await pool.run(job('too-many'))
    expect(refused && !refused.ok && refused.kind).toBe('policy')
    expect((await running)?.ok).toBe(true)
    expect((await queued)?.ok).toBe(true)
    pool.shutdown()
  })
})

describe('sandbox worker switch', () => {
  it('is on unless explicitly disabled', () => {
    expect(sandboxWorkerEnabled({})).toBe(true)
    expect(sandboxWorkerEnabled({ LAYLAFLOW_SANDBOX_WORKER: '0' })).toBe(false)
    expect(sandboxWorkerEnabled({ LAYLAFLOW_SANDBOX_WORKER: 'false' })).toBe(false)
    expect(sandboxWorkerEnabled({ LAYLAFLOW_SANDBOX_WORKER: 'off' })).toBe(false)
    expect(sandboxWorkerEnabled({ LAYLAFLOW_SANDBOX_WORKER: '1' })).toBe(true)
    expect(sandboxWorkerEnabled({ LAYLAFLOW_SANDBOX_WORKER: 'true' })).toBe(true)
  })

  it('runJsSandbox goes through the worker when enabled', async () => {
    process.env.LAYLAFLOW_SANDBOX_WORKER = '1'
    process.env.LAYLAFLOW_SANDBOX_WORKER_FILE = join(dir, 'echo.cjs')
    resetSharedSandboxPoolForTests()
    try {
      const r = await runJsSandbox({ code: 'from-the-worker' })
      expect(r.ok && r.result).toBe('from-the-worker')
    } finally {
      delete process.env.LAYLAFLOW_SANDBOX_WORKER
      delete process.env.LAYLAFLOW_SANDBOX_WORKER_FILE
      resetSharedSandboxPoolForTests()
    }
  })

  it('runJsSandbox falls back to running inline when the worker file is missing', async () => {
    process.env.LAYLAFLOW_SANDBOX_WORKER = '1'
    process.env.LAYLAFLOW_SANDBOX_WORKER_FILE = join(dir, 'nope.cjs')
    resetSharedSandboxPoolForTests()
    try {
      const r = await runJsSandbox({ code: '' }) // empty code is refused by the inline path itself
      expect(r.ok).toBe(false)
      expect(!r.ok && r.kind).toBe('policy')
      expect(!r.ok && r.message).toContain('code is empty')
    } finally {
      delete process.env.LAYLAFLOW_SANDBOX_WORKER
      delete process.env.LAYLAFLOW_SANDBOX_WORKER_FILE
      resetSharedSandboxPoolForTests()
    }
  })

  it('the worker entry only calls the inline sandbox, and the build step cannot fail the build', () => {
    expect(readFileSync('src/services/js-sandbox-worker.ts', 'utf8')).toContain('runJsSandboxInline(msg.params)')
    const build = JSON.parse(readFileSync('package.json', 'utf8')).scripts.build as string
    expect(build).toContain('js-sandbox-worker.js || echo')
  })
  it('the Docker image fails to build when the sandbox worker bundle or QuickJS files are missing', () => {
    const dockerfile = readFileSync('Dockerfile', 'utf8')
    expect(dockerfile).toContain('test -s .next/standalone/js-sandbox-worker.js')
    expect(dockerfile).toContain('quickjs-emscripten-core/dist')
    expect(dockerfile).toContain('@jitl/quickjs-singlefile-cjs-release-sync/dist')
  })
})
