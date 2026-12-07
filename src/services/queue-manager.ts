import crypto from 'node:crypto'

// Queue manager: BullMQ (Redis) with in-memory fallback
import { Queue, Worker, Job as BullJob } from 'bullmq'
import type Redis from 'ioredis'
import { reportError } from '@/lib/error-reporter'
import { redactUrlCredentials } from '@/lib/logger'

// ── Types ───────────────────────────────────────────────

interface QueueManager {
  enqueue(queueName: string, jobData: Record<string, unknown>, opts?: { jobId?: string; delay?: number }): Promise<string>
  requeue(queueName: string, jobId: string, jobData: Record<string, unknown>): Promise<string>
  createWorker(queueName: string, handler: (job: { id: string; data: Record<string, unknown> }) => Promise<unknown>, opts?: { concurrency?: number }): Promise<void>
  getJobStatus(jobId: string): Promise<{ id: string; status: string; result?: unknown; error?: string; createdAt?: number } | null>
  setupCrashRecovery(): void
  isRedis(): boolean
  ready(): Promise<void>
  /** Stop taking new jobs; jobs already running continue. Used at the start of shutdown. */
  pauseIntake(): Promise<void>
  close(): Promise<void>
}

// ── In-memory implementation ─────────────────────────────

interface MemJob {
  id: string
  data: Record<string, unknown>
  status: 'pending' | 'active' | 'completed' | 'failed'
  result?: unknown
  error?: string
  createdAt: number
}

// Next.js compiles instrumentation.ts and route handlers into separate module
// graphs, each with its own copy of module-level state. The dev-mode execution
// worker registers its handler (and recovery scans requeue) through the
// instrumentation graph, while enqueue() runs through the route graph — with
// per-module Maps the two never see each other's queues and every run sits
// pending until the 60s recovery scan bridges the gap. Stashing the maps on
// globalThis makes the whole process share one queue.
type MemHandler = (job: { id: string; data: Record<string, unknown> }) => Promise<unknown>
const globalQueueState = globalThis as typeof globalThis & {
  __laylaflowMemoryQueues?: Map<string, MemJob[]>
  __laylaflowMemoryJobRegistry?: Map<string, MemJob>
  __laylaflowMemoryWorkerHandlers?: Map<string, MemHandler>
  __laylaflowMemoryActiveWorkers?: Map<string, boolean>
}
const memoryQueues = (globalQueueState.__laylaflowMemoryQueues ??= new Map<string, MemJob[]>())
// Job IDs are scoped to a queue in BullMQ. Keep the same invariant in memory.
const jobRegistry = (globalQueueState.__laylaflowMemoryJobRegistry ??= new Map<string, MemJob>())
const memoryJobKey = (queueName: string, jobId: string) => `${queueName}\u0000${jobId}`
const workerHandlers = (globalQueueState.__laylaflowMemoryWorkerHandlers ??= new Map<string, MemHandler>())
const activeWorkers = (globalQueueState.__laylaflowMemoryActiveWorkers ??= new Map<string, boolean>())

function getMemQueue(queueName: string): MemJob[] {
  if (!memoryQueues.has(queueName)) {
    memoryQueues.set(queueName, [])
  }
  return memoryQueues.get(queueName)!
}

async function processMemQueue(queueName: string) {
  if (activeWorkers.get(queueName)) return
  const handler = workerHandlers.get(queueName)
  if (!handler) return

  activeWorkers.set(queueName, true)
  try {
    const queue = getMemQueue(queueName)
    while (queue.length > 0) {
      const job = queue.shift()
      if (!job) break
      job.status = 'active'
      try {
        job.result = await handler({ id: job.id, data: job.data })
        job.status = 'completed'
      } catch (err) {
        job.error = err instanceof Error ? err.message : 'Job failed'
        job.status = 'failed'
        // A failed job used to vanish silently into the registry; surface it so
        // stuck pending executions are diagnosable from dev.log alone.
        reportError(err instanceof Error ? err : new Error(String(err)), { service: `queue-manager:mem-job:${queueName}:${job.id}` })
      }
    }
  } finally {
    activeWorkers.set(queueName, false)
  }
}

function createMemoryManager(): QueueManager {
  return {
    async enqueue(queueName, jobData, opts) {
      const id = opts?.jobId || `job-${crypto.randomUUID()}`
      // Mirror BullMQ's jobId deduplication in the in-memory fallback. Repeated
      // enqueue calls for the same durable execution must not create multiple
      // queue entries; intentional recovery/retry goes through requeue().
      const registryKey = memoryJobKey(queueName, id)
      const existing = jobRegistry.get(registryKey)
      if (existing) return existing.id
      const job: MemJob = {
        id,
        data: jobData,
        status: 'pending',
        createdAt: Date.now(),
      }
      jobRegistry.set(registryKey, job)
      const delay = opts?.delay
      if (delay && delay > 0) {
        setTimeout(() => {
          getMemQueue(queueName).push(job)
          processMemQueue(queueName).catch(err => reportError(err instanceof Error ? err : new Error(String(err)), { service: `queue-manager:mem-pump:${queueName}` }))
        }, delay)
      } else {
        getMemQueue(queueName).push(job)
        processMemQueue(queueName).catch(err => reportError(err instanceof Error ? err : new Error(String(err)), { service: `queue-manager:mem-pump:${queueName}` }))
      }
      return id
    },
    async requeue(queueName, jobId, jobData) {
      const registryKey = memoryJobKey(queueName, jobId)
      const existing = jobRegistry.get(registryKey)
      if (existing) {
        if (existing.status === 'active' || existing.status === 'pending') return existing.id
        // A completed job may correspond to a durable DB record that has since
        // transitioned back to pending (e.g. human approval). Re-publish it.
        existing.status = 'pending'
        existing.data = jobData
        existing.error = undefined
        existing.result = undefined
        getMemQueue(queueName).push(existing)
        processMemQueue(queueName).catch(err => reportError(err instanceof Error ? err : new Error(String(err)), { service: `queue-manager:mem-pump:${queueName}` }))
        return existing.id
      }
      return this.enqueue(queueName, jobData, { jobId })
    },
    async createWorker(queueName, handler) {
      workerHandlers.set(queueName, handler)
      // Drain any existing pending jobs
      processMemQueue(queueName).catch(err => reportError(err instanceof Error ? err : new Error(String(err)), { service: `queue-manager:mem-pump:${queueName}` }))
    },
    async getJobStatus(jobId) {
      // The public status API accepts only a job ID; IDs may exist in multiple
      // queues, so return the first registered matching job as before.
      const job = [...jobRegistry.values()].find((candidate) => candidate.id === jobId)
      if (!job) return null
      return {
        id: job.id,
        status: job.status,
        result: job.result,
        error: job.error,
        createdAt: job.createdAt,
      }
    },
    setupCrashRecovery() {
      process.on('exit', () => {
        for (const job of jobRegistry.values()) {
          if (job.status === 'active') {
            job.status = 'failed'
            job.error = 'Worker crashed'
          }
        }
      })
    },
    isRedis() { return false },
    async ready() {},
    async pauseIntake() { /* in-memory queue is development only */ },
    async close() { /* no-op */ },
  }
}

// ── BullMQ (Redis) implementation ────────────────────────

let redisConnection: Redis | null = null
const bullQueues = new Map<string, Queue>()
const bullWorkers = new Map<string, Worker>()

function createRedisManager(redisUrl: string): QueueManager {
  // Lazy import ioredis to avoid hard-failing when Redis is unavailable
  let IoRedis: typeof import('ioredis').default | null = null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    IoRedis = require('ioredis')
  } catch {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ioredis is required in production for durable execution queues')
    }
    process.stderr.write(JSON.stringify({
      level: 'warn',
      msg: 'ioredis not available, using in-memory queue for development only',
      ts: new Date().toISOString(),
    }) + '\n')
    return createMemoryManager()
  }

  if (!IoRedis) return createMemoryManager()
  redisConnection = new IoRedis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy(times) {
      const delay = Math.min(times * 200, 5000)
      return delay
    },
  })

  redisConnection.on('error', (err) => {
    process.stderr.write(JSON.stringify({
      level: 'error',
      msg: 'Redis connection error',
      error: redactUrlCredentials(err.message),
      ts: new Date().toISOString(),
    }) + '\n')
  })

  return {
    async enqueue(queueName, jobData, opts) {
      let queue = bullQueues.get(queueName)
      if (!queue) {
        queue = new Queue(queueName, {
          connection: redisConnection!,
          defaultJobOptions: {
            removeOnComplete: { count: 1000 },
            removeOnFail: { count: 5000 },
            attempts: 1,
            backoff: { type: 'exponential', delay: 2000 },
          },
        })
        bullQueues.set(queueName, queue)
      }

      const job = await queue.add(queueName, jobData, {
        jobId: opts?.jobId || undefined,
        delay: opts?.delay,
      })
      return job.id ?? ''
    },

    async requeue(queueName, jobId, jobData) {
      let queue = bullQueues.get(queueName)
      if (!queue) {
        queue = new Queue(queueName, {
          connection: redisConnection!,
          defaultJobOptions: {
            removeOnComplete: { count: 1000 },
            removeOnFail: { count: 5000 },
            attempts: 1,
            backoff: { type: 'exponential', delay: 2000 },
          },
        })
        bullQueues.set(queueName, queue)
      }
      const existing = await queue.getJob(jobId)
      if (existing) {
        const state = await existing.getState()
        if (['active', 'waiting', 'delayed'].includes(state)) return existing.id ?? jobId
        if (state === 'failed') {
          await existing.retry('failed')
          return existing.id ?? jobId
        }
        if (state === 'completed') {
          // BullMQ retains a bounded history of completed jobs. Remove the old
          // completed job before publishing the durable execution again.
          await existing.remove()
        }
      }
      const job = await queue.add(queueName, jobData, { jobId })
      return job.id ?? jobId
    },
    async createWorker(queueName, handler, opts) {
      // Avoid duplicate workers
      if (bullWorkers.has(queueName)) return

      const worker = new Worker(queueName, async (job: BullJob) => {
        return handler({ id: job.id ?? '', data: job.data as Record<string, unknown> })
      }, {
        connection: redisConnection!,
        concurrency: opts?.concurrency || 5,
        autorun: true,
      })

      worker.on('failed', (job, err) => {
        process.stderr.write(JSON.stringify({
          level: 'error',
          msg: 'Job failed',
          queue: queueName,
          jobId: job?.id,
          error: err.message,
          ts: new Date().toISOString(),
        }) + '\n')
        // Forward to the vendor-neutral error reporter. Only the
        // executionId and workflowId are extracted from the job data —
        // the triggerData payload is never forwarded.
        const data = (job?.data || {}) as Record<string, unknown>
        const executionId = typeof data.executionId === 'string' ? data.executionId : undefined
        const workflowId = typeof data.workflowId === 'string' ? data.workflowId : undefined
        reportError(err, { service: `worker:job:${queueName}`, executionId, workflowId })
      })

      worker.on('error', (err) => {
        process.stderr.write(JSON.stringify({
          level: 'error',
          msg: 'Worker error',
          queue: queueName,
          error: err.message,
          ts: new Date().toISOString(),
        }) + '\n')
        // Worker-level errors are not tied to a specific job. Report
        // them under the worker:queue service so they are distinguishable
        // from per-job failures in the webhook.
        reportError(err, { service: `worker:queue:${queueName}` })
      })

      bullWorkers.set(queueName, worker)
    },

    async getJobStatus(jobId) {
      // Search all known queues for the job
      for (const [, queue] of bullQueues) {
        const job = await queue.getJob(jobId)
        if (job) {
          const state = await job.getState()
          return {
            id: job.id ?? '',
            status: state,
            result: job.returnvalue,
            error: job.failedReason,
            createdAt: job.timestamp,
          }
        }
      }
      return null
    },

    setupCrashRecovery() {
      const gracefulShutdown = async () => {
        process.stderr.write(JSON.stringify({
          level: 'info',
          msg: 'Graceful shutdown: closing BullMQ workers and queues',
          ts: new Date().toISOString(),
        }) + '\n')

        const closePromises: Promise<unknown>[] = []
        for (const [, worker] of bullWorkers) {
          closePromises.push(worker.close())
        }
        for (const [, queue] of bullQueues) {
          closePromises.push(queue.close())
        }
        await Promise.all(closePromises)

        if (redisConnection) {
          redisConnection.quit()
        }
      }

      process.on('SIGTERM', () => {
        gracefulShutdown().finally(() => process.exit(0))
      })
      process.on('SIGINT', () => {
        gracefulShutdown().finally(() => process.exit(0))
      })
    },

    isRedis() { return true },

    async ready() {
      await redisConnection!.ping()
    },

    async pauseIntake() {
      await Promise.all([...bullWorkers.values()].map((worker) => worker.pause(true)))
    },

    async close() {
      const closePromises: Promise<unknown>[] = []
      for (const [, worker] of bullWorkers) {
        closePromises.push(worker.close())
      }
      for (const [, queue] of bullQueues) {
        closePromises.push(queue.close())
      }
      await Promise.all(closePromises)
      if (redisConnection) {
        redisConnection.quit()
      }
    },
  }
}

// ── Factory ──────────────────────────────────────────────

let manager: QueueManager | null = null

export function getQueueManager(): QueueManager {
  if (!manager) {
    const redisUrl = process.env.REDIS_URL
    if (redisUrl) {
      process.stderr.write(JSON.stringify({
        level: 'info',
        msg: 'Initializing BullMQ queue with Redis',
        ts: new Date().toISOString(),
      }) + '\n')
      manager = createRedisManager(redisUrl)
    } else {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('REDIS_URL is required in production; durable execution queues cannot use the in-memory fallback')
      }
      process.stderr.write(JSON.stringify({
        level: 'warn',
        msg: 'REDIS_URL not set — using in-memory queue for development only',
        ts: new Date().toISOString(),
      }) + '\n')
      manager = createMemoryManager()
    }
  }
  return manager
}

// Re-export convenience wrappers that delegate to the manager
export async function enqueue(
  queueName: string,
  jobData: Record<string, unknown>,
  opts?: { jobId?: string; delay?: number },
): Promise<string> {
  return getQueueManager().enqueue(queueName, jobData, opts)
}

export async function requeue(
  queueName: string,
  jobId: string,
  jobData: Record<string, unknown>,
): Promise<string> {
  return getQueueManager().requeue(queueName, jobId, jobData)
}

export async function createWorker(
  queueName: string,
  handler: (job: { id: string; data: Record<string, unknown> }) => Promise<unknown>,
  opts?: { concurrency?: number },
): Promise<void> {
  return getQueueManager().createWorker(queueName, handler, opts)
}

export async function getJobStatus(jobId: string) {
  return getQueueManager().getJobStatus(jobId)
}

export function setupCrashRecovery() {
  getQueueManager().setupCrashRecovery()
}

export function isRedisQueue(): boolean {
  return getQueueManager().isRedis()
}

export async function assertQueueReady(): Promise<void> {
  await getQueueManager().ready()
}

/** Stop taking new jobs while running ones finish. A no-op when no queue manager exists yet. */
export async function pauseQueueIntake(): Promise<void> {
  if (manager) await manager.pauseIntake()
}

export async function closeQueueManager() {
  if (manager) {
    await manager.close()
    manager = null
  }
}
