/**
 * Runs sandbox jobs on a worker thread instead of the server's own thread.
 *
 * QuickJS executes synchronously, so a runaway `while (true) {}` in a customer's code node freezes the
 * thread it runs on until the interrupt deadline. On a worker thread the web server keeps answering, and
 * if the VM ever ignores its deadline the parent kills the whole thread and starts a fresh one.
 *
 * One persistent worker, jobs run one at a time in arrival order (a worker is a single thread anyway).
 * Everything here fails soft: if the worker file is missing or the worker cannot start, `run` returns
 * `null` and the caller runs the job inline, exactly as before. On by default (the production build
 * bundles `js-sandbox-worker.js` next to `server.js`); set LAYLAFLOW_SANDBOX_WORKER=0 to run inline.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { JsSandboxResult } from './js-sandbox'

export interface SandboxJob {
  code: string
  input?: Record<string, unknown>
  timeoutMs: number
  memoryLimitBytes: number
  maxOutputBytes: number
}

export interface PoolOptions {
  workerFile: string
  /** Extra time past the job deadline before the thread is killed. */
  graceMs?: number
  /** Jobs allowed to wait behind the running one. */
  maxQueue?: number
  /** After a failed start, how long to stay on the inline path before trying again. */
  cooldownMs?: number
}

interface Pending {
  id: number
  job: SandboxJob
  resolve: (r: JsSandboxResult | null) => void
}

const fail = (kind: 'timeout' | 'runtime' | 'policy', message: string, startedAt: number): JsSandboxResult =>
  ({ ok: false, kind, message, logs: [], durationMs: Date.now() - startedAt })

export class SandboxWorkerPool {
  private worker: Worker | null = null
  private current: (Pending & { startedAt: number; timer: ReturnType<typeof setTimeout> }) | null = null
  private readonly queue: Pending[] = []
  private nextId = 1
  private everWorked = false
  private brokenUntil = 0
  private readonly graceMs: number
  private readonly maxQueue: number
  private readonly cooldownMs: number

  constructor(private readonly options: PoolOptions, private readonly now: () => number = Date.now) {
    this.graceMs = options.graceMs ?? 1_500
    this.maxQueue = options.maxQueue ?? 50
    this.cooldownMs = options.cooldownMs ?? 60_000
  }

  /** Result of the job, or `null` when the worker is unavailable and the caller should run it inline. */
  run(job: SandboxJob): Promise<JsSandboxResult | null> {
    if (this.now() < this.brokenUntil || !existsSync(this.options.workerFile)) return Promise.resolve(null)
    if (this.queue.length >= this.maxQueue) {
      return Promise.resolve(fail('policy', 'Code execution is busy. Try again in a few seconds.', Date.now()))
    }
    return new Promise((resolve) => {
      this.queue.push({ id: this.nextId++, job, resolve })
      this.pump()
    })
  }

  shutdown(): void {
    const w = this.worker
    this.worker = null
    if (this.current) { clearTimeout(this.current.timer); this.current.resolve(null); this.current = null }
    for (const p of this.queue.splice(0)) p.resolve(null)
    void w?.terminate()
  }

  private spawn(): Worker | null {
    if (this.worker) return this.worker
    try {
      const w = new Worker(this.options.workerFile, { resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 } })
      w.on('message', (msg: { id: number; result: JsSandboxResult }) => this.onMessage(w, msg))
      w.on('error', (err) => this.onGone(w, err instanceof Error ? err.message : String(err)))
      w.on('exit', (code) => this.onGone(w, `worker exited with code ${code}`))
      this.worker = w
      return w
    } catch {
      this.brokenUntil = this.now() + this.cooldownMs
      return null
    }
  }

  private pump(): void {
    if (this.current) return
    const next = this.queue.shift()
    if (!next) return
    const w = this.spawn()
    if (!w) { next.resolve(null); for (const p of this.queue.splice(0)) p.resolve(null); return }
    const startedAt = Date.now()
    const timer = setTimeout(() => this.onWatchdog(w), next.job.timeoutMs + this.graceMs)
    this.current = { ...next, startedAt, timer }
    w.postMessage({ id: next.id, params: next.job })
  }

  private onMessage(w: Worker, msg: { id: number; result: JsSandboxResult }): void {
    if (w !== this.worker || !this.current || this.current.id !== msg?.id) return
    const done = this.current
    clearTimeout(done.timer)
    this.current = null
    this.everWorked = true
    done.resolve(msg.result)
    this.pump()
  }

  /** The VM ignored its own deadline: kill the thread so the server is never held hostage. */
  private onWatchdog(w: Worker): void {
    if (w !== this.worker || !this.current) return
    const done = this.current
    this.current = null
    this.worker = null
    void w.terminate()
    done.resolve(fail('timeout', `JavaScript execution exceeded the ${done.job.timeoutMs}ms deadline`, done.startedAt))
    this.pump()
  }

  /** The worker crashed, ran out of memory, or never started. */
  private onGone(w: Worker, reason: string): void {
    if (w !== this.worker) return
    this.worker = null
    const done = this.current
    this.current = null
    if (done) {
      clearTimeout(done.timer)
      if (!this.everWorked) {
        // Never completed a job: the worker file itself is bad. Stay inline for a while.
        this.brokenUntil = this.now() + this.cooldownMs
        done.resolve(null)
        for (const p of this.queue.splice(0)) p.resolve(null)
        return
      }
      done.resolve(fail('runtime', `JavaScript sandbox worker stopped (${reason.slice(0, 200)})`, done.startedAt))
    }
    this.pump()
  }
}

// ─── Shared pool, on by default, disabled by environment ──────────────────

let shared: SandboxWorkerPool | null | undefined

export function sandboxWorkerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.LAYLAFLOW_SANDBOX_WORKER ?? '').trim().toLowerCase()
  if (v === '0' || v === 'false' || v === 'off') return false
  return true
}

export function sharedSandboxPool(): SandboxWorkerPool | null {
  if (shared !== undefined) return shared
  if (!sandboxWorkerEnabled()) { shared = null; return shared }
  const file = process.env.LAYLAFLOW_SANDBOX_WORKER_FILE || join(process.cwd(), 'js-sandbox-worker.js')
  shared = new SandboxWorkerPool({ workerFile: file })
  return shared
}

export function resetSharedSandboxPoolForTests(): void { shared?.shutdown(); shared = undefined }
