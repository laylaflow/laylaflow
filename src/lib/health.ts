import { validateEnv } from '@/lib/env'
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_MS } from '@/lib/worker-heartbeat-contract'

export type HealthCheck = { status: 'ok' | 'degraded' | 'down'; latencyMs?: number; error?: string }
export type HealthPayload = {
  status: 'healthy' | 'degraded' | 'unhealthy'
  timestamp: string
  totalLatencyMs: number
  checks: Record<string, HealthCheck>
}

let cached: { payload: HealthPayload; expiresAt: number; httpStatus: number } | null = null
let inFlight: Promise<{ payload: HealthPayload; httpStatus: number }> | null = null

const CACHE_MS = 5_000
const DB_HEALTH_TIMEOUT_MS = 3_000
const REDIS_HEALTH_TIMEOUT_MS = 2_000

async function collectHealth(): Promise<{ payload: HealthPayload; httpStatus: number }> {
  const startTime = Date.now()
  const checks: Record<string, HealthCheck> = {}

  const { valid, missing } = validateEnv()
  checks.env = valid
    ? { status: 'ok' }
    : { status: 'down', error: 'Required environment configuration is missing' }
  if (!valid) console.error('[health] missing required environment configuration', { count: missing.length })

  try {
    const { supabaseAdmin } = await import('@/lib/db')
    const dbStart = Date.now()
    const { error } = await supabaseAdmin
      .from('organizations')
      .select('id')
      .limit(1)
      .abortSignal(AbortSignal.timeout(DB_HEALTH_TIMEOUT_MS))
      .maybeSingle()
    checks.database = error
      ? { status: 'down', error: 'Database health check failed' }
      : { status: 'ok', latencyMs: Date.now() - dbStart }
  } catch {
    checks.database = { status: 'down', error: 'Database health check failed' }
  }

  if (process.env.REDIS_URL) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const IoRedis = require('ioredis')
    const redis = new IoRedis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      connectTimeout: REDIS_HEALTH_TIMEOUT_MS,
      commandTimeout: REDIS_HEALTH_TIMEOUT_MS,
      lazyConnect: true,
      enableOfflineQueue: false,
    })
    const redisStart = Date.now()
    try {
      await redis.connect()
      await redis.ping()
      checks.redis = { status: 'ok', latencyMs: Date.now() - redisStart }

      const workerStart = Date.now()
      const now = Date.now()
      await redis.zremrangebyscore(WORKER_HEARTBEAT_KEY, '-inf', now - WORKER_HEARTBEAT_TTL_MS)
      const activeWorkers = Number(await redis.zcard(WORKER_HEARTBEAT_KEY))
      checks.worker = activeWorkers > 0
        ? { status: 'ok', latencyMs: Date.now() - workerStart }
        : { status: 'down', error: 'No live execution worker heartbeat' }
    } catch {
      checks.redis = { status: 'down', error: 'Redis health check failed' }
      checks.worker = { status: 'down', error: 'Worker heartbeat could not be checked' }
    } finally {
      redis.disconnect()
    }
  } else {
    checks.redis = { status: 'degraded', error: 'REDIS_URL not configured' }
    checks.worker = { status: 'down', error: 'Worker heartbeat unavailable without Redis' }
  }

  const allOk = Object.values(checks).every((check) => check.status === 'ok')
  const anyDown = Object.values(checks).some((check) => check.status === 'down')
  const status = anyDown ? 'unhealthy' : allOk ? 'healthy' : 'degraded'
  const httpStatus = anyDown ? 503 : 200
  // This endpoint is unauthenticated (monitoring scripts and uptime probes
  // hit it), so the payload deliberately excludes runtime version and process
  // uptime — both are fingerprinting material for an attacker watching the
  // deployment. Consumers (scripts/lib/health-monitor.mjs,
  // scripts/test-runtime-local.mjs) read only `status` and `checks`.
  const payload: HealthPayload = {
    status,
    timestamp: new Date().toISOString(),
    totalLatencyMs: Date.now() - startTime,
    checks,
  }

  return { payload, httpStatus }
}

/** The current health snapshot, shared by the health endpoint and the status page. Briefly cached. */
export async function getHealth(): Promise<{ payload: HealthPayload; httpStatus: number }> {
  const now = Date.now()
  if (cached && cached.expiresAt > now) return { payload: cached.payload, httpStatus: cached.httpStatus }
  if (!inFlight) {
    inFlight = collectHealth().finally(() => {
      inFlight = null
    })
  }
  const result = await inFlight
  cached = { ...result, expiresAt: Date.now() + CACHE_MS }
  return result
}
