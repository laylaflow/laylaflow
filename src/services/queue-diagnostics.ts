/**
 * Queue and worker operational diagnostics (read-only).
 *
 * Phase 2 work package 2.4 — "Expose actionable operational diagnostics
 * without leaking secrets or payloads" (docs/PHASE_2_ADVANCED_AUTOMATION.md,
 * docs/REMAINING_WORK_ALL_PHASES.md).
 *
 * Strictly additive: a new read-only service beside the existing execution
 * worker and queue-fairness module. It aggregates columns that already exist
 * on `executions` (status, created_at, started_at, worker_heartbeat_at,
 * queue_deferred_at, queue_republish_count, dead_letter_reason,
 * finished_at) into an operator-facing snapshot. It never mutates a row,
 * never reads trigger payloads, and never decodes sealed error contents —
 * the snapshot carries counts, reason codes and timestamps only.
 *
 * Semantics
 * - Exact totals (status counts, pending total, dead-letter totals) come
 *   from PostgREST exact-count queries, so they are correct at any scale.
 * - Per-row statistics (oldest pending age, deferral markers, republish
 *   pressure, heartbeat freshness) are computed over a bounded oldest-first
 *   scan. When the exact total exceeds the scan bound the snapshot flags
 *   `sampled: true` so operators know those figures cover the oldest slice
 *   of the backlog, not the whole queue.
 * - Heartbeat staleness mirrors the worker's stale-lease reclaim rule:
 *   a running row with a missing heartbeat (or a heartbeat/started marker
 *   older than WORKER_HEARTBEAT_STALE_MS) is one the recovery loop will
 *   reclaim. The threshold mirrors STALE_RUNNING_EXECUTION_LEASE_MS in
 *   execution-worker.ts; test 168 pins both sources to the same value so
 *   they cannot drift apart.
 * - Dead-letter reason codes come from the shared constant in
 *   execution-queue-fairness.ts (single source of truth). Unknown reasons
 *   surface in an `other` bucket so a future reason code is visible even
 *   before this module learns about it.
 * - Fail loud: a diagnostics endpoint that silently reported zeros during a
 *   database outage would mislead operators, so any query error is logged
 *   and rethrown as an Error for the API layer to surface as a 500.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import type { ExecutionStatus } from '@/lib/types'
import { DEAD_LETTER_REASON_QUEUE_REPUBLISH, maxQueueRepublishAttempts } from './execution-queue-fairness'
import logger from '@/lib/logger'

/**
 * Heartbeats older than this mark a running execution as stale (the
 * recovery loop will reclaim it). Mirrors the worker's
 * STALE_RUNNING_EXECUTION_LEASE_MS; pinned by test 168.
 */
export const WORKER_HEARTBEAT_STALE_MS = 120_000

/**
 * Upper bound on pending/running rows inspected for per-row statistics.
 * Exact totals always come from count queries regardless of this bound.
 */
export const QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT = 500

/**
 * A pending row whose republish count has reached this fraction of the
 * configured republish limit is reported as approaching dead-letter.
 */
export const QUEUE_DIAGNOSTICS_APPROACHING_FRACTION = 0.5

/** The statuses LaylaFlow assigns to executions today (src/lib/types.ts). */
const KNOWN_STATUSES: readonly ExecutionStatus[] = [
  'pending',
  'running',
  'waiting',
  'completed',
  'failed',
  'timeout',
  'cancelled',
]

/** Dead-letter reason codes this module reports individually. */
const KNOWN_DEAD_LETTER_REASONS: readonly string[] = [DEAD_LETTER_REASON_QUEUE_REPUBLISH]

export interface QueueDiagnosticsSnapshot {
  generatedAt: string
  /** Exact execution counts per status across the scoped projects; `other` covers any unknown status value. */
  statusCounts: Record<string, number>
  pending: {
    /** Exact count of pending executions (count query, not the sample). */
    total: number
    /** True when the exact total exceeded the scan bound and per-row figures cover only the oldest slice. */
    sampled: boolean
    oldestCreatedAt: string | null
    oldestAgeMs: number | null
    /** Rows carrying a queue-deferral marker (waiting on an org concurrency ceiling), within the scanned slice. */
    deferred: number
    oldestDeferredAt: string | null
    maxRepublishCount: number
    /** Rows at or beyond the approaching threshold, within the scanned slice. */
    approachingDeadLetter: number
    republishLimit: number
    approachingThreshold: number
  }
  running: {
    /** Exact count of running executions (count query, not the sample). */
    total: number
    sampled: boolean
    /** Running rows whose heartbeat marker is younger than WORKER_HEARTBEAT_STALE_MS. */
    withFreshHeartbeat: number
    /** Running rows the recovery loop would reclaim (missing or stale heartbeat), within the scanned slice. */
    withStaleHeartbeat: number
    oldestStartedAt: string | null
  }
  deadLetters: {
    /** Exact count of dead-lettered executions (reason set at all). */
    total: number
    /** Reason code → exact count for known codes, plus `other` for anything untracked. */
    byReason: Record<string, number>
    latestFinishedAt: string | null
  }
}

/**
 * One exact-count query against the scoped executions table, with an
 * optional concrete filter (equals / is-not-null). Builder construction and
 * await are wrapped together: any failure (including a synchronously
 * throwing client) is logged and rethrown as a plain Error — diagnostics
 * fail loud rather than reporting misleading zeros.
 */
async function exactCount(
  projectIds: string[],
  filter?: { column: 'status' | 'dead_letter_reason'; equals?: string; isNotNull?: boolean },
): Promise<number> {
  try {
    const base = supabaseAdmin
      .from(TABLES.executions)
      .select('id', { count: 'exact', head: true })
      .in('project_id', projectIds)
    let query = base
    if (filter?.isNotNull) query = query.not(filter.column, 'is', null)
    if (filter?.equals !== undefined) query = query.eq(filter.column, filter.equals)
    const { count, error } = await query
    if (error) throw error
    return count ?? 0
  } catch (error) {
    logger.error({ error }, 'Queue diagnostics count query failed')
    throw new Error('Queue diagnostics query failed')
  }
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** Empty snapshot for an empty scope — shape-stable, no queries issued. */
function emptySnapshot(nowIso: string): QueueDiagnosticsSnapshot {
  const limit = maxQueueRepublishAttempts()
  const statusCounts: Record<string, number> = { other: 0 }
  for (const status of KNOWN_STATUSES) statusCounts[status] = 0
  const byReason: Record<string, number> = { other: 0 }
  for (const reason of KNOWN_DEAD_LETTER_REASONS) byReason[reason] = 0
  return {
    generatedAt: nowIso,
    statusCounts,
    pending: {
      total: 0,
      sampled: false,
      oldestCreatedAt: null,
      oldestAgeMs: null,
      deferred: 0,
      oldestDeferredAt: null,
      maxRepublishCount: 0,
      approachingDeadLetter: 0,
      republishLimit: limit,
      approachingThreshold: Math.ceil(limit * QUEUE_DIAGNOSTICS_APPROACHING_FRACTION),
    },
    running: {
      total: 0,
      sampled: false,
      withFreshHeartbeat: 0,
      withStaleHeartbeat: 0,
      oldestStartedAt: null,
    },
    deadLetters: {
      total: 0,
      byReason,
      latestFinishedAt: null,
    },
  }
}

/**
 * Collect the operator-facing queue snapshot for an organization's
 * projects. Org scoping is resolved by the caller (the route uses
 * getOrgProjectIds, the same convention as the dead-letters endpoint), so
 * every query here is already project-scoped. An empty project list
 * short-circuits to a zeroed snapshot without touching the database.
 */
export async function collectQueueDiagnostics(projectIds: string[]): Promise<QueueDiagnosticsSnapshot> {
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  if (projectIds.length === 0) return emptySnapshot(nowIso)

  const limit = maxQueueRepublishAttempts()
  const approachingThreshold = Math.ceil(limit * QUEUE_DIAGNOSTICS_APPROACHING_FRACTION)
  const staleCutoff = now - WORKER_HEARTBEAT_STALE_MS

  // Exact totals first: one total count plus one per known status.
  const total = await exactCount(projectIds)
  const statusCounts: Record<string, number> = { other: 0 }
  let knownTotal = 0
  for (const status of KNOWN_STATUSES) {
    const count = await exactCount(projectIds, { column: 'status', equals: status })
    statusCounts[status] = count
    knownTotal += count
  }
  statusCounts.other = Math.max(0, total - knownTotal)

  // Pending backlog statistics over a bounded oldest-first scan.
  let pendingSlice: Array<Record<string, unknown>>
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.executions)
      .select('created_at,queue_deferred_at,queue_republish_count')
      .eq('status', 'pending')
      .in('project_id', projectIds)
      .order('created_at', { ascending: true })
      .range(0, QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT - 1)
    if (error) throw error
    pendingSlice = (data || []) as Array<Record<string, unknown>>
  } catch (error) {
    logger.error({ error }, 'Queue diagnostics pending scan failed')
    throw new Error('Queue diagnostics query failed')
  }
  const oldestCreatedAt = typeof pendingSlice[0]?.created_at === 'string' ? String(pendingSlice[0].created_at) : null
  const oldestAgeMs = parseTimestamp(oldestCreatedAt) !== null ? Math.max(0, now - (parseTimestamp(oldestCreatedAt) as number)) : null
  let deferred = 0
  let oldestDeferredAt: string | null = null
  let oldestDeferredMs: number | null = null
  let maxRepublishCount = 0
  let approachingDeadLetter = 0
  for (const row of pendingSlice) {
    const deferredAt = parseTimestamp(row.queue_deferred_at)
    if (deferredAt !== null) {
      deferred += 1
      if (oldestDeferredMs === null || deferredAt < oldestDeferredMs) {
        oldestDeferredMs = deferredAt
        oldestDeferredAt = String(row.queue_deferred_at)
      }
    }
    const republish = Number(row.queue_republish_count)
    const republishSafe = Number.isSafeInteger(republish) && republish > 0 ? republish : 0
    if (republishSafe > maxRepublishCount) maxRepublishCount = republishSafe
    if (republishSafe >= approachingThreshold) approachingDeadLetter += 1
  }

  // Running heartbeat freshness over a bounded oldest-started-first scan.
  let runningSlice: Array<Record<string, unknown>>
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.executions)
      .select('started_at,worker_heartbeat_at')
      .eq('status', 'running')
      .in('project_id', projectIds)
      .order('started_at', { ascending: true })
      .range(0, QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT - 1)
    if (error) throw error
    runningSlice = (data || []) as Array<Record<string, unknown>>
  } catch (error) {
    logger.error({ error }, 'Queue diagnostics running scan failed')
    throw new Error('Queue diagnostics query failed')
  }
  // Mirrors the worker's reclaim query exactly:
  // `.or('worker_heartbeat_at.is.null,worker_heartbeat_at.lt.<cutoff>')` —
  // a running row with a missing (or too old) heartbeat is one the recovery
  // loop will reclaim. There is no started_at fallback for membership in
  // this set; the worker only falls back to started_at when computing the
  // age of rows it has already selected.
  let withFreshHeartbeat = 0
  let withStaleHeartbeat = 0
  for (const row of runningSlice) {
    const heartbeat = parseTimestamp(row.worker_heartbeat_at)
    if (heartbeat !== null && heartbeat >= staleCutoff) withFreshHeartbeat += 1
    else withStaleHeartbeat += 1
  }
  const oldestStartedAt = typeof runningSlice[0]?.started_at === 'string' ? String(runningSlice[0].started_at) : null

  // Dead-letter totals: exact total via the not-null reason filter, exact
  // counts per known reason code, and an `other` bucket for anything else.
  const deadLetterTotal = await exactCount(projectIds, { column: 'dead_letter_reason', isNotNull: true })
  const byReason: Record<string, number> = { other: 0 }
  let knownDeadLetters = 0
  for (const reason of KNOWN_DEAD_LETTER_REASONS) {
    const count = await exactCount(projectIds, { column: 'dead_letter_reason', equals: reason })
    byReason[reason] = count
    knownDeadLetters += count
  }
  byReason.other = Math.max(0, deadLetterTotal - knownDeadLetters)
  let latestRow: Record<string, unknown> | undefined
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.executions)
      .select('finished_at')
      .not('dead_letter_reason', 'is', null)
      .in('project_id', projectIds)
      .order('finished_at', { ascending: false })
      .range(0, 0)
    if (error) throw error
    latestRow = ((data || []) as Array<Record<string, unknown>>)[0]
  } catch (error) {
    logger.error({ error }, 'Queue diagnostics dead-letter scan failed')
    throw new Error('Queue diagnostics query failed')
  }
  const latestFinishedAt = typeof latestRow?.finished_at === 'string' ? String(latestRow.finished_at) : null

  return {
    generatedAt: nowIso,
    statusCounts,
    pending: {
      total: statusCounts.pending,
      sampled: statusCounts.pending > QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT,
      oldestCreatedAt,
      oldestAgeMs,
      deferred,
      oldestDeferredAt,
      maxRepublishCount,
      approachingDeadLetter,
      republishLimit: limit,
      approachingThreshold,
    },
    running: {
      total: statusCounts.running,
      sampled: statusCounts.running > QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT,
      withFreshHeartbeat,
      withStaleHeartbeat,
      oldestStartedAt,
    },
    deadLetters: {
      total: deadLetterTotal,
      byReason,
      latestFinishedAt,
    },
  }
}
