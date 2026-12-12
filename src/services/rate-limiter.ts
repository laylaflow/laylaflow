import crypto from 'node:crypto'

/**
 * Rate Limiter — Redis-backed with in-memory fallback.
 *
 * When REDIS_URL is set, rate limits are shared across all instances
 * (correct for serverless / multi-process deployments).
 * When REDIS_URL is absent, falls back to in-memory sliding window
 * (single-instance only — a warning is logged).
 */

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  resetAt: number
  limit: number
}

// ── Redis implementation ──────────────────────────────────

let redisClient: import('ioredis').default | null = null
let redisReady = false

async function getRedis(): Promise<import('ioredis').default | null> {
  if (redisClient) {
    if (redisReady) return redisClient
    const status = (redisClient as unknown as { status?: string }).status
    if (status && !['end', 'close', 'wait'].includes(status)) {
      try { await redisClient.ping(); redisReady = true; return redisClient } catch {}
    }
    try { await redisClient.quit() } catch {}
    redisClient = null
    redisReady = false
  }

  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) return null

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const IoRedis = require('ioredis')
    const client = new IoRedis(redisUrl, { maxRetriesPerRequest: 3 }) as import('ioredis').default
    redisClient = client
    client.on('ready', () => { redisReady = true })
    client.on('error', () => { redisReady = false })
    client.on('end', () => { redisReady = false; redisClient = null })
    // Wait for ready or timeout after 2s
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), 2000)
      client.once('ready', () => { clearTimeout(timer); resolve() })
    })
    return client
  } catch {
    return null
  }
}

/**
 * Redis SLIDING WINDOW log implementation.
 * Uses a sorted set where score = timestamp, value = unique entry ID.
 * O(log N) per request via ZRANGEBYSCORE + ZREMRANGEBYSCORE.
 */
async function redisRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitResult> {
  const redis = await getRedis()
  if (!redis) throw new Error('Redis not available')

  const now = Date.now()
  const windowStart = now - windowMs
  const entryId = `${now}-${crypto.randomUUID()}`

  // Keep the check+insert atomic. A pipeline can oversubscribe the limit when
  // many requests arrive simultaneously because each caller observes a stale
  // cardinality before the other callers finish their insert.
  const script = `
    redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
    local count = redis.call('ZCARD', KEYS[1])
    if count >= tonumber(ARGV[2]) then
      local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
      local resetAt = tonumber(ARGV[3])
      if oldest[2] then resetAt = tonumber(oldest[2]) + tonumber(ARGV[4]) end
      return {0, count, resetAt}
    end
    redis.call('ZADD', KEYS[1], ARGV[3], ARGV[5])
    redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]) + 1000)
    return {1, count + 1, tonumber(ARGV[3]) + tonumber(ARGV[4])}
  `
  const raw = await redis.eval(script, 1, key, windowStart, limit, now, windowMs, entryId) as [number, number, number]
  const allowed = Number(raw?.[0]) === 1
  const count = Number(raw?.[1] || 0)
  const resetAt = Number(raw?.[2] || now + windowMs)
  const remaining = Math.max(0, limit - count)

  return { allowed, remaining, resetAt, limit }
}

// ── In-memory fallback ─────────────────────────────────────

interface MemEntry {
  timestamps: number[]
}

const memStore = new Map<string, MemEntry>()
let memWarned = false

function memCleanup(entry: MemEntry, windowMs: number): void {
  const cutoff = Date.now() - 2 * windowMs
  entry.timestamps = entry.timestamps.filter(t => t > cutoff)
}

function memRateLimit(
  identifier: string,
  limit: number,
  windowMs: number,
): RateLimitResult {
  if (!memWarned) {
    memWarned = true
    process.stderr.write(JSON.stringify({
      level: 'warn',
      msg: 'Rate limiting using in-memory store (not shared across instances). Set REDIS_URL for production.',
      ts: new Date().toISOString(),
    }) + '\n')
  }

  const now = Date.now()
  const windowStart = now - windowMs

  let entry = memStore.get(identifier)
  if (!entry) {
    entry = { timestamps: [] }
    memStore.set(identifier, entry)
  }

  memCleanup(entry, windowMs)
  entry.timestamps = entry.timestamps.filter(t => t > windowStart)

  const allowed = entry.timestamps.length < limit
  const remaining = Math.max(0, limit - entry.timestamps.length - (allowed ? 1 : 0))
  const resetAt = entry.timestamps.length > 0
    ? entry.timestamps[0] + windowMs
    : now + windowMs

  if (allowed) {
    entry.timestamps.push(now)
  }

  return { allowed, remaining, resetAt, limit }
}

// ── Public API ─────────────────────────────────────────────

/**
 * Check rate limit for a given identifier.
 * Uses Redis when available, falls back to in-memory.
 */
export async function checkRateLimit(
  identifier: string,
  limit = 100,
  windowMs = 60000,
): Promise<RateLimitResult> {
  // Try Redis first
  if (process.env.REDIS_URL) {
    try {
      return await redisRateLimit(identifier, limit, windowMs)
    } catch (error) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(`Distributed rate limiter unavailable: ${error instanceof Error ? error.message : 'Redis failure'}`)
      }
    }
  }
  return memRateLimit(identifier, limit, windowMs)
}

/** Test-only: clears the in-memory counters so one test cannot exhaust another test's limits. */
export function resetRateLimitStoreForTests(): void {
  memStore.clear()
}

function configuredLimit(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 1 && value <= 100_000 ? value : fallback
}

export async function checkUserRateLimit(userId: string): Promise<RateLimitResult> {
  if (!userId.trim()) throw new TypeError('userId is required for rate limiting')
  return checkRateLimit(`rl:user:${userId}`, configuredLimit('RATE_LIMIT_PER_MIN', 100), 60000)
}

export async function checkIpRateLimit(ip: string): Promise<RateLimitResult> {
  if (!ip.trim() || ip === 'unknown') throw new TypeError('A resolved client IP is required for per-IP rate limiting')
  return checkRateLimit(`rl:ip:${ip}`, configuredLimit('RATE_LIMIT_IP_PER_MIN', 200), 60000)
}

/** Shared organization ceiling: all members and API tokens consume the same distributed bucket. */
export async function checkOrgRateLimit(orgId: string): Promise<RateLimitResult> {
  if (!orgId.trim()) throw new TypeError('orgId is required for workspace rate limiting')
  return checkRateLimit(`rl:org:${orgId}`, configuredLimit('RATE_LIMIT_ORG_PER_MIN', 600), 60000)
}

/**
 * Stricter, separately-namespaced limiter for unauthenticated
 * login/register/password-reset attempts (AUDIT-FOLLOWUP fix —
 * /api/auth had no rate limiting at all, unlike every other route, which
 * get per-user limiting from createHandlers()). Deliberately its own `rl:auth:`
 * key namespace rather than reusing checkIpRateLimit's `rl:ip:` bucket: an
 * IP that's also hitting the public webhook endpoint (shared office NAT,
 * etc.) should not have its login attempts throttled by webhook traffic,
 * or vice versa. 10/min is intentionally tight — a legitimate user very
 * rarely submits the login form more than a handful of times a minute,
 * while credential stuffing needs far more attempts than that to be
 * effective.
 */
export async function checkAuthRateLimit(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`rl:auth:${ip}`, 10, 60000)
}


/** Public bearer-link controls. Token keys are hashed so raw approval links never enter Redis keys. */
export async function checkPublicHandoffIpRateLimit(ip: string): Promise<RateLimitResult> {
  const limit = configuredLimit('PUBLIC_HANDOFF_IP_PER_MIN', 60)
  const key = ip === 'unknown' ? 'rl:handoff:ip:unresolved' : `rl:handoff:ip:${ip}`
  return checkRateLimit(key, limit, 60000)
}

export async function checkPublicHandoffTokenRateLimit(token: string): Promise<RateLimitResult> {
  if (!token) throw new TypeError('Handoff token is required for rate limiting')
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
  return checkRateLimit(`rl:handoff:token:${tokenHash}`, configuredLimit('PUBLIC_HANDOFF_TOKEN_PER_MIN', 10), 60000)
}
