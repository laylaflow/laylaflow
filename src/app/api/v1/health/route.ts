import { NextResponse } from 'next/server'
import { validateEnv } from '@/lib/env'

type HealthCheck = { status: 'ok' | 'degraded' | 'down'; latencyMs?: number; error?: string }
type HealthPayload = {
  status: 'healthy' | 'degraded' | 'unhealthy'
  timestamp: string
  totalLatencyMs: number
  checks: Record<string, HealthCheck>
}

let cached: { payload: HealthPayload; expiresAt: number; httpStatus: number } | null = null
let inFlight: Promise<{ payload: HealthPayload; httpStatus: number }> | null = null

const CACHE_MS = 5_000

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
      .maybeSingle()
    checks.database = error
      ? { status: 'down', error: 'Database health check failed' }
      : { status: 'ok', latencyMs: Date.now() - dbStart }
  } catch {
    checks.database = { status: 'down', error: 'Database health check failed' }
  }

  try {
    if (process.env.REDIS_URL) {
      const redisStart = Date.now()
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const IoRedis = require('ioredis')
      const redis = new IoRedis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 2000 })
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          redis.disconnect()
          reject(new Error('timeout'))
        }, 2000)
        redis.once('ready', () => {
          clearTimeout(timer)
          redis.disconnect()
          resolve()
        })
        redis.once('error', () => {
          clearTimeout(timer)
          redis.disconnect()
          reject(new Error('connection failed'))
        })
      })
      checks.redis = { status: 'ok', latencyMs: Date.now() - redisStart }
    } else {
      checks.redis = { status: 'degraded', error: 'REDIS_URL not configured' }
    }
  } catch {
    checks.redis = { status: 'down', error: 'Redis health check failed' }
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

/**
 * GET /api/v1/health — bounded, unauthenticated health check.
 * Results are briefly cached to prevent monitoring bursts from creating
 * dependency connection storms while retaining rapid failure detection.
 */
export async function GET() {
  const now = Date.now()
  if (cached && cached.expiresAt > now) {
    return NextResponse.json(cached.payload, {
      status: cached.httpStatus,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Health-Status': cached.payload.status,
      },
    })
  }

  if (!inFlight) {
    inFlight = collectHealth().finally(() => {
      inFlight = null
    })
  }

  const result = await inFlight
  cached = { ...result, expiresAt: Date.now() + CACHE_MS }
  return NextResponse.json(result.payload, {
    status: result.httpStatus,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Health-Status': result.payload.status,
    },
  })
}
