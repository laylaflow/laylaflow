import { randomUUID } from 'node:crypto'
import Redis from 'ioredis'
import logger from '@/lib/logger'
import { WORKER_HEARTBEAT_INTERVAL_MS, WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_MS } from '@/lib/worker-heartbeat-contract'

/**
 * Publishes a process-scoped heartbeat after the queue workers have started.
 * Each process owns one sorted-set member, so one replica shutting down cannot
 * erase another replica's liveness. Stale members are pruned on every write.
 */
export async function startWorkerHeartbeat(): Promise<() => Promise<void>> {
  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) throw new Error('REDIS_URL is required for worker heartbeat')

  const redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
    lazyConnect: true,
    enableOfflineQueue: false,
  })
  const workerId = `${process.env.WORKER_INSTANCE_ID?.trim() || 'worker'}:${process.pid}:${randomUUID()}`
  let stopped = false
  let inFlight = false
  let timer: ReturnType<typeof setInterval> | null = null

  const writeHeartbeat = async (): Promise<void> => {
    if (stopped || inFlight) return
    inFlight = true
    try {
      const now = Date.now()
      const results = await redis.multi()
        .zadd(WORKER_HEARTBEAT_KEY, now, workerId)
        .zremrangebyscore(WORKER_HEARTBEAT_KEY, '-inf', now - WORKER_HEARTBEAT_TTL_MS)
        .expire(WORKER_HEARTBEAT_KEY, 120)
        .exec()
      if (!results || results.some(([error]) => error !== null)) {
        throw new Error('Worker heartbeat Redis transaction failed')
      }
    } finally {
      inFlight = false
    }
  }

  try {
    await redis.connect()
    await writeHeartbeat()
  } catch (error) {
    redis.disconnect()
    throw error
  }

  timer = setInterval(() => {
    void writeHeartbeat().catch(error => {
      logger.error({ err: error }, 'Worker heartbeat write failed; health probe will mark the worker unavailable')
    })
  }, WORKER_HEARTBEAT_INTERVAL_MS)
  timer.unref?.()

  let stopPromise: Promise<void> | null = null
  return () => {
    if (!stopPromise) {
      stopped = true
      if (timer) clearInterval(timer)
      stopPromise = (async () => {
        try {
          await redis.zrem(WORKER_HEARTBEAT_KEY, workerId)
          await redis.quit()
        } catch (error) {
          logger.warn({ err: error }, 'Could not remove worker heartbeat during shutdown')
          redis.disconnect()
        }
      })()
    }
    return stopPromise
  }
}
