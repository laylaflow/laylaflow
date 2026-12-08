// ===== Virtual Office: circuit breaker =====
//
// When most of an office's recent runs fail, every new run burns AI tokens and provider calls for nothing. This
// sweep asks the database to pause any office whose recent runs are mostly failures (migration 0233). The decision
// and the write are one atomic statement inside `trip_office_circuit_breaker`, so two workers can never both trip
// the same office and a manual pause is never overwritten. A pause by the breaker carries a visible reason; a
// person resumes the office from the Office page once the cause is fixed, and runs that finished before that
// resume are ignored so it does not trip again on the same old failures.

import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { writeChainedAuditLog } from '@/services/audit-log-chaining'

export const BREAKER_DEFAULT_WINDOW_MINUTES = 15
export const BREAKER_DEFAULT_FAILURE_THRESHOLD = 5
export const BREAKER_DEFAULT_MIN_FAILURE_RATIO = 0.8
const SWEEP_INTERVAL_MS = 60_000

let timer: ReturnType<typeof setInterval> | null = null
let inFlight = false

function readNumber(name: string, fallback: number, min: number, max: number, integer: boolean): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
    logger.warn({ name, value: raw }, 'Ignoring invalid office circuit breaker setting; using the default')
    return fallback
  }
  return parsed
}

/** OFFICE_CIRCUIT_BREAKER_ENABLED=false turns the breaker off. On by default. */
export function isOfficeCircuitBreakerEnabled(): boolean {
  const raw = process.env.OFFICE_CIRCUIT_BREAKER_ENABLED
  if (raw === undefined) return true
  return !['false', '0', 'off', 'no'].includes(raw.trim().toLowerCase())
}

export function officeBreakerSettings(): { windowMinutes: number; failureThreshold: number; minFailureRatio: number } {
  return {
    windowMinutes: readNumber('OFFICE_CIRCUIT_BREAKER_WINDOW_MINUTES', BREAKER_DEFAULT_WINDOW_MINUTES, 1, 1440, true),
    failureThreshold: readNumber('OFFICE_CIRCUIT_BREAKER_FAILURES', BREAKER_DEFAULT_FAILURE_THRESHOLD, 2, 1000, true),
    minFailureRatio: readNumber('OFFICE_CIRCUIT_BREAKER_RATIO', BREAKER_DEFAULT_MIN_FAILURE_RATIO, 0.01, 1, false),
  }
}

export interface TrippedOffice {
  orgId: string
  failedRuns: number
  completedRuns: number
}

/** Run one check. Never throws. Overlapping calls in one process are skipped. */
export async function tripOfficeCircuitBreakers(): Promise<TrippedOffice[]> {
  if (!isOfficeCircuitBreakerEnabled() || inFlight) return []
  inFlight = true
  try {
    const settings = officeBreakerSettings()
    const { data, error } = await supabaseAdmin.rpc('trip_office_circuit_breaker', {
      p_window_minutes: settings.windowMinutes,
      p_failure_threshold: settings.failureThreshold,
      p_min_failure_ratio: settings.minFailureRatio,
    })
    if (error) {
      logger.error({ error }, 'Office circuit breaker check failed')
      return []
    }
    const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : []
    const tripped: TrippedOffice[] = []
    for (const row of rows) {
      const orgId = typeof row?.tripped_org_id === 'string' ? row.tripped_org_id : ''
      if (!orgId) continue
      tripped.push({ orgId, failedRuns: Number(row.failed_runs ?? 0), completedRuns: Number(row.completed_runs ?? 0) })
    }
    for (const office of tripped) {
      logger.warn({ ...office, windowMinutes: settings.windowMinutes }, 'Office paused automatically by the circuit breaker')
      try {
        await writeChainedAuditLog({
          orgId: office.orgId,
          action: 'office.circuit_breaker_tripped',
          resourceType: 'virtual_office',
          resourceId: office.orgId,
          metadata: { failedRuns: office.failedRuns, completedRuns: office.completedRuns, windowMinutes: settings.windowMinutes, failureThreshold: settings.failureThreshold, minFailureRatio: settings.minFailureRatio },
        })
      } catch (auditError) {
        // The office is already paused; a missing audit row must not undo that or stop the other offices.
        logger.error({ orgId: office.orgId, error: auditError instanceof Error ? auditError.message : String(auditError) }, 'Office circuit breaker audit write failed')
      }
    }
    return tripped
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'Office circuit breaker threw')
    return []
  } finally {
    inFlight = false
  }
}

export function startOfficeCircuitBreaker(): void {
  if (!isOfficeCircuitBreakerEnabled()) { logger.info('Office circuit breaker disabled'); return }
  timer = setInterval(() => { void tripOfficeCircuitBreakers() }, SWEEP_INTERVAL_MS)
  if (timer.unref) timer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS, ...officeBreakerSettings() }, 'Office circuit breaker started')
}

export function stopOfficeCircuitBreaker(): void {
  if (timer) { clearInterval(timer); timer = null }
}

export function __resetOfficeCircuitBreakerForTests(): void {
  inFlight = false
}
