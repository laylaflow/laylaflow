/**
 * Public status snapshot — the data behind `GET /api/v1/status`.
 *
 * Strictly additive: a new service. No existing code is modified; no
 * new database tables are introduced.
 *
 * The snapshot is intentionally a SMALL fixed shape with NO operational
 * detail beyond per-component booleans and a timestamp:
 *
 *   {
 *     status:    'ok' | 'degraded' | 'down',
 *     database:  boolean,   // Supabase reachable for a 1-row select
 *     queue:     boolean,   // Redis ping succeeded (or REDIS_URL is
 *                           // legitimately unset in dev)
 *     worker:    boolean,   // at least one running execution has a
 *                           // fresh worker_heartbeat_at (≤ 120s stale)
 *     timestamp: string     // ISO-8601
 *   }
 *
 * No versions, hostnames, counts, organization data, or error text —
 * the endpoint is unauthenticated and the response is cached at the
 * edge. See PRODUCTION.md and the work-package spec.
 *
 * The checks reuse what `/api/v1/health` already exercises (database +
 * Redis) plus the existing `executions.worker_heartbeat_at` column
 * (see src/services/execution-worker.ts and queue-diagnostics.ts).
 */
import { supabaseAdmin, TABLES } from '@/lib/db'
import { WORKER_HEARTBEAT_STALE_MS } from '@/services/queue-diagnostics'
import logger from '@/lib/logger'

export type StatusValue = 'ok' | 'degraded' | 'down'

export interface StatusSnapshot {
  status: StatusValue
  database: boolean
  queue: boolean
  worker: boolean
  timestamp: string
}

// ─── Caching (in-memory, burst protection) ──────────────────────────────
// The HTTP layer adds a 30s Cache-Control: public, max-age=30 header so
// CDNs and proxies can serve cached responses. This in-memory cache is a
// SECONDARY guard: it prevents a sudden burst of uncached requests (e.g.
// when the CDN cache misses simultaneously across regions) from creating
// a connection storm on the database and Redis. The window is shorter
// than the CDN TTL so fresh failures surface quickly even when the CDN
// is still serving a stale ok.
const IN_MEMORY_CACHE_MS = 5_000
let cachedSnapshot: { snapshot: StatusSnapshot; expiresAt: number } | null = null
let inFlight: Promise<StatusSnapshot> | null = null

// ─── Component checks ──────────────────────────────────────────────────

/**
 * Check whether the database accepts a 1-row select.
 * Mirrors the check in /api/v1/health. Timeout is enforced by Supabase's
 * client. Returns true if the query succeeded, false otherwise.
 */
async function checkDatabase(): Promise<boolean> {
  try {
    const { error } = await supabaseAdmin
      .from(TABLES.organizations)
      .select('id')
      .limit(1)
      .maybeSingle()
    return !error
  } catch {
    return false
  }
}

/**
 * Check whether Redis (the BullMQ backing queue) accepts a PING.
 *
 * When REDIS_URL is unset, the worker falls back to the in-memory queue
 * (development only — see PRODUCTION.md). In that mode the queue is
 * "ok" from a public-status perspective because there is nothing
 * broken to surface; in production REDIS_URL is required and the
 * ping will run.
 */
async function checkQueue(): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) {
    // In dev (no REDIS_URL), the in-memory queue is healthy by
    // definition. In production, validateEnv() would already have
    // refused to start the server, so reaching this branch means we
    // are in dev.
    return process.env.NODE_ENV !== 'production'
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const IoRedis = require('ioredis')
    const redis = new IoRedis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 2000 })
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
    return true
  } catch {
    return false
  }
}

/**
 * Worker health, judged from the executions table:
 *  - running work with at least one fresh heartbeat      -> healthy
 *  - running work, every heartbeat stale                  -> unhealthy
 *  - nothing running and nothing waiting too long         -> healthy (idle)
 *  - nothing running but a pending execution older than
 *    PENDING_STUCK_MS (nobody picked it up)               -> unhealthy
 */
// A pending execution waiting longer than this with no worker running anything means no worker is consuming the queue.
const PENDING_STUCK_MS = 5 * 60_000

async function checkWorkerHeartbeat(): Promise<boolean> {
  try {
    const staleCutoffMs = Date.now() - WORKER_HEARTBEAT_STALE_MS
    // Fetch running executions with a non-null heartbeat, then filter
    // by freshness in JS. This mirrors the array-style query in
    // queue-diagnostics.ts and works with the in-memory supabase mock
    // used in tests (the mock supports .eq and .not 'is' but does not
    // emulate .gte or .limit). On a real Supabase the unbounded scan
    // is bounded in practice by the number of running executions,
    // which is itself bounded by the worker's concurrency caps.
    const { data, error } = await supabaseAdmin
      .from(TABLES.executions)
      .select('worker_heartbeat_at')
      .eq('status', 'running')
    if (error) return false
    const rows = (data || []) as Array<Record<string, unknown>>
    if (rows.length === 0) {
      // Idle is healthy, unless work is waiting and nobody is picking it up.
      const { data: waiting, error: waitingError } = await supabaseAdmin
        .from(TABLES.executions)
        .select('created_at')
        .eq('status', 'pending')
        .order('created_at', { ascending: true })
        .limit(1)
      if (waitingError) return false
      const oldest = ((waiting || []) as Array<Record<string, unknown>>)[0]?.created_at
      if (typeof oldest !== 'string') return true
      const oldestMs = Date.parse(oldest)
      return !Number.isFinite(oldestMs) || Date.now() - oldestMs < PENDING_STUCK_MS
    }
    // Work is running: healthy only if at least one run has a fresh heartbeat.
    return rows.some(row => {
      const heartbeat = row.worker_heartbeat_at
      if (typeof heartbeat !== 'string') return false
      const heartbeatMs = Date.parse(heartbeat)
      if (!Number.isFinite(heartbeatMs)) return false
      return heartbeatMs >= staleCutoffMs
    })
  } catch {
    return false
  }
}

// ─── Snapshot assembly ──────────────────────────────────────────────────

async function collectStatusSnapshot(): Promise<StatusSnapshot> {
  // Run the three checks in parallel so the snapshot's wall-clock
  // latency is the slowest check, not the sum.
  const [database, queue, worker] = await Promise.all([
    checkDatabase(),
    checkQueue(),
    checkWorkerHeartbeat(),
  ])

  let status: StatusValue
  if (!database) {
    // The database is the source of truth for the worker heartbeat too,
    // so a database failure means we cannot trust any other component
    // signal. Surface as `down` so monitoring pages flip red.
    status = 'down'
  } else if (!queue || !worker) {
    status = 'degraded'
  } else {
    status = 'ok'
  }

  return {
    status,
    database,
    queue,
    worker,
    timestamp: new Date().toISOString(),
  }
}

/**
 * Build a status snapshot. Uses a short in-memory cache + an in-flight
 * dedupe so a burst of requests only triggers ONE round of dependency
 * checks. Callers (the /api/v1/status route) are responsible for the
 * HTTP Cache-Control header.
 */
export async function getStatusSnapshot(): Promise<StatusSnapshot> {
  const now = Date.now()
  if (cachedSnapshot && cachedSnapshot.expiresAt > now) {
    return cachedSnapshot.snapshot
  }
  if (!inFlight) {
    inFlight = collectStatusSnapshot().finally(() => {
      inFlight = null
    })
  }
  try {
    const snapshot = await inFlight
    cachedSnapshot = { snapshot, expiresAt: Date.now() + IN_MEMORY_CACHE_MS }
    return snapshot
  } catch (error) {
    // collectStatusSnapshot should never throw (each check has its own
    // try/catch), but if it somehow does, log and synthesize a `down`
    // snapshot instead of propagating the error to the route.
    logger.error({ error }, 'Status snapshot collection threw unexpectedly')
    return {
      status: 'down',
      database: false,
      queue: false,
      worker: false,
      timestamp: new Date().toISOString(),
    }
  }
}

// ─── Test-only helpers ─────────────────────────────────────────────────

/** Reset the in-memory cache and any in-flight collection. Test-only. */
export function _resetStatusSnapshotForTesting(): void {
  cachedSnapshot = null
  inFlight = null
}
