/**
 * Operational gauges for the Prometheus scrape (queue depth, dead letters, stuck runs, overdue
 * approvals, paused offices).
 *
 * The numbers come from one read-only database call (`operational_metrics`, migration 0236), not
 * from in-process counters, so every web replica and the worker report the same truth. The result
 * is cached for a few seconds so a scrape storm cannot hammer the database. A failed refresh never
 * fails the scrape: `laylaflow_operational_metrics_up` drops to 0 (alert on it) and the last
 * successful numbers stay until the next success.
 */
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { setGauge } from '@/lib/metrics'

export const OPERATIONAL_METRICS_TTL_MS = 15_000
/** A slow database must never stall a scrape (Prometheus times out at 10s by default). */
export const OPERATIONAL_METRICS_TIMEOUT_MS = 3_000

let lastRefreshAt = 0
let lastOk = false
let inFlight: Promise<boolean> | null = null

function num(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

/** Copy one RPC result into the gauges. Unknown or malformed fields are skipped, never guessed. */
export function applyOperationalMetrics(row: Record<string, unknown>): void {
  const executions: Array<[string, string]> = [
    ['pending', 'executions_pending'],
    ['running', 'executions_running'],
    ['waiting', 'executions_waiting'],
    ['dead_lettered', 'executions_dead_lettered'],
    ['stale_running', 'stale_running_executions'],
  ]
  for (const [state, field] of executions) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_executions_current', value, { state })
  }
  const lastHour: Array<[string, string]> = [
    ['failed', 'executions_failed_1h'],
    ['completed', 'executions_completed_1h'],
    ['timeout', 'executions_timed_out_1h'],
  ]
  for (const [outcome, field] of lastHour) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_executions_last_hour', value, { outcome })
  }
  const oldest = num(row.oldest_pending_seconds)
  if (oldest !== null) setGauge('laylaflow_oldest_pending_execution_seconds', oldest)
  const replays = num(row.auto_replays_24h)
  if (replays !== null) setGauge('laylaflow_dead_letter_auto_replays_24h', replays)
  const approvalFields: Array<[string, string]> = [['pending', 'approvals_pending'], ['overdue', 'approvals_overdue']]
  for (const [state, field] of approvalFields) {
    const value = num(row[field])
    if (value !== null) setGauge('laylaflow_approvals_current', value, { state })
  }
  const paused = num(row.offices_paused)
  if (paused !== null) setGauge('laylaflow_offices_paused', paused, { cause: 'any' })
  const breaker = num(row.offices_paused_by_breaker)
  if (breaker !== null) setGauge('laylaflow_offices_paused', breaker, { cause: 'circuit_breaker' })
}

/** Refresh the gauges when the cache is stale. Never throws. Resolves to whether the numbers are fresh. */
export async function refreshOperationalMetrics(now: number = Date.now()): Promise<boolean> {
  if (lastOk && now - lastRefreshAt < OPERATIONAL_METRICS_TTL_MS) return true
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('operational_metrics timed out')), OPERATIONAL_METRICS_TIMEOUT_MS)
      })
      const { data, error } = await Promise.race([
        Promise.resolve(supabaseAdmin.rpc('operational_metrics')),
        timeout,
      ]).finally(() => { if (timer) clearTimeout(timer) })
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
        if (error) logger.error({ error }, 'Operational metrics refresh failed')
        lastOk = false
        setGauge('laylaflow_operational_metrics_up', 0)
        return false
      }
      applyOperationalMetrics(data as Record<string, unknown>)
      lastRefreshAt = now
      lastOk = true
      setGauge('laylaflow_operational_metrics_up', 1)
      return true
    } catch (error) {
      logger.error({ error: error instanceof Error ? error.message : String(error) }, 'Operational metrics refresh threw')
      lastOk = false
      setGauge('laylaflow_operational_metrics_up', 0)
      return false
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

export function __resetOperationalMetricsForTests(): void {
  lastRefreshAt = 0
  lastOk = false
  inFlight = null
}
