// Phase 2 work package 2.4 — Queue and worker reliability: actionable
// operational diagnostics without leaking secrets or payloads
// (docs/PHASE_2_ADVANCED_AUTOMATION.md 2.4, docs/REMAINING_WORK_ALL_PHASES.md).
//
// Layers covered:
// - snapshot aggregation against fixture data (exact status counts, pending
//   backlog pressure, heartbeat freshness, dead-letter reason totals)
// - sampling flag when the exact total exceeds the bounded per-row scan
// - fail-loud semantics (empty scope short-circuits; database errors reject)
// - service source contracts: read-only by construction, no payload or
//   sealed-error access, shared dead-letter reason constant, stale
//   threshold mirrors the worker's reclaim rule (matching tests 67/74/166)
// - route source contract: org-scoped, optional project narrowing, no
//   direct database access
// - CI wiring contract: the 0101 SQL regression suite stays reachable
import { describe, expect, test, beforeEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  WORKER_HEARTBEAT_STALE_MS,
  QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT,
  QUEUE_DIAGNOSTICS_APPROACHING_FRACTION,
  collectQueueDiagnostics,
} from '@/services/queue-diagnostics'
import { DEAD_LETTER_REASON_QUEUE_REPUBLISH, DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS } from '@/services/execution-queue-fairness'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const root = process.cwd()
const serviceSource = fs.readFileSync(path.join(root, 'src/services/queue-diagnostics.ts'), 'utf8')
const routeSource = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/queue-diagnostics/route.ts'), 'utf8')
const workerSource = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
const ciSource = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
const disposableDbSource = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')

// ── Snapshot aggregation (fixture-backed) ───────────────────────────────────

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  ;(supabaseAdmin as unknown as { from: unknown }).from = createFakeSupabaseFrom(rowsByTable)
}

const NOW = Date.now()
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()

describe('collectQueueDiagnostics', () => {
  beforeEach(resetFixtures)

  test('an empty project scope returns a zeroed snapshot without touching the database', async () => {
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = () => {
      throw new Error('database must not be reached for an empty scope')
    }
    const snapshot = await collectQueueDiagnostics([])
    expect(snapshot.statusCounts).toEqual({
      pending: 0, running: 0, waiting: 0, completed: 0, failed: 0, timeout: 0, cancelled: 0, other: 0,
    })
    expect(snapshot.pending.total).toBe(0)
    expect(snapshot.pending.sampled).toBe(false)
    expect(snapshot.pending.oldestCreatedAt).toBeNull()
    expect(snapshot.pending.oldestAgeMs).toBeNull()
    expect(snapshot.running.withStaleHeartbeat).toBe(0)
    expect(snapshot.deadLetters.total).toBe(0)
    expect(snapshot.deadLetters.latestFinishedAt).toBeNull()
    expect(Number.isFinite(Date.parse(snapshot.generatedAt))).toBe(true)
  })

  test('exact status counts include every known status plus an other bucket', async () => {
    rowsByTable[TABLES.executions] = [
      { id: 'a', project_id: 'p1', status: 'pending', created_at: iso(1000) },
      { id: 'b', project_id: 'p1', status: 'pending', created_at: iso(2000) },
      { id: 'c', project_id: 'p2', status: 'running', worker_heartbeat_at: iso(1000), started_at: iso(1100) },
      { id: 'd', project_id: 'p2', status: 'waiting' },
      { id: 'e', project_id: 'p1', status: 'completed' },
      { id: 'f', project_id: 'p1', status: 'failed' },
      { id: 'g', project_id: 'p1', status: 'timeout' },
      { id: 'h', project_id: 'p1', status: 'cancelled' },
      { id: 'i', project_id: 'p1', status: 'mystery-legacy-status' },
    ]
    const snapshot = await collectQueueDiagnostics(['p1', 'p2'])
    expect(snapshot.statusCounts.pending).toBe(2)
    expect(snapshot.statusCounts.running).toBe(1)
    expect(snapshot.statusCounts.waiting).toBe(1)
    expect(snapshot.statusCounts.completed).toBe(1)
    expect(snapshot.statusCounts.failed).toBe(1)
    expect(snapshot.statusCounts.timeout).toBe(1)
    expect(snapshot.statusCounts.cancelled).toBe(1)
    expect(snapshot.statusCounts.other).toBe(1)
  })

  test('scoping is project-based: rows outside the given projects are excluded', async () => {
    rowsByTable[TABLES.executions] = [
      { id: 'a', project_id: 'p1', status: 'pending', created_at: iso(1000) },
      { id: 'b', project_id: 'p-other', status: 'pending', created_at: iso(1000) },
    ]
    const snapshot = await collectQueueDiagnostics(['p1'])
    expect(snapshot.pending.total).toBe(1)
    expect(snapshot.statusCounts.other).toBe(0)
  })

  test('pending backlog statistics report oldest age, deferrals and republish pressure', async () => {
    rowsByTable[TABLES.executions] = [
      { id: 'old', project_id: 'p1', status: 'pending', created_at: iso(90_000) },
      {
        id: 'pressured',
        project_id: 'p1',
        status: 'pending',
        created_at: iso(60_000),
        queue_deferred_at: iso(30_000),
        queue_republish_count: 61,
      },
      { id: 'deferred', project_id: 'p1', status: 'pending', created_at: iso(45_000), queue_deferred_at: iso(40_000) },
      { id: 'young', project_id: 'p1', status: 'pending', created_at: iso(5_000) },
    ]
    const snapshot = await collectQueueDiagnostics(['p1'])
    expect(snapshot.pending.total).toBe(4)
    expect(snapshot.pending.sampled).toBe(false)
    expect(snapshot.pending.oldestCreatedAt).toBe(iso(90_000))
    expect(snapshot.pending.oldestAgeMs).toBeGreaterThanOrEqual(89_000)
    expect(snapshot.pending.oldestAgeMs).toBeLessThanOrEqual(91_000)
    expect(snapshot.pending.deferred).toBe(2)
    expect(snapshot.pending.oldestDeferredAt).toBe(iso(40_000))
    expect(snapshot.pending.maxRepublishCount).toBe(61)
    expect(snapshot.pending.republishLimit).toBe(DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS)
    expect(snapshot.pending.approachingThreshold).toBe(Math.ceil(DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS * QUEUE_DIAGNOSTICS_APPROACHING_FRACTION))
    expect(snapshot.pending.approachingDeadLetter).toBe(1)
  })

  test('pending figures flag sampling when the exact total exceeds the bounded scan', async () => {
    const rows: FakeRow[] = []
    for (let i = 0; i < QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT + 1; i += 1) {
      rows.push({ id: `pending-${i}`, project_id: 'p1', status: 'pending', created_at: iso(i * 1000) })
    }
    rowsByTable[TABLES.executions] = rows
    const snapshot = await collectQueueDiagnostics(['p1'])
    expect(snapshot.pending.total).toBe(QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT + 1)
    expect(snapshot.pending.sampled).toBe(true)
  })

  test('at the scan bound exactly, statistics are exact rather than sampled', async () => {
    const rows: FakeRow[] = []
    for (let i = 0; i < QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT; i += 1) {
      rows.push({ id: `pending-${i}`, project_id: 'p1', status: 'pending', created_at: iso(i * 1000) })
    }
    rowsByTable[TABLES.executions] = rows
    const snapshot = await collectQueueDiagnostics(['p1'])
    expect(snapshot.pending.total).toBe(QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT)
    expect(snapshot.pending.sampled).toBe(false)
  })

  test('running heartbeat freshness mirrors the worker reclaim rule', async () => {
    rowsByTable[TABLES.executions] = [
      // Fresh heartbeat.
      { id: 'fresh', project_id: 'p1', status: 'running', started_at: iso(60_000), worker_heartbeat_at: iso(1000) },
      // Stale heartbeat: older than the reclaim threshold.
      { id: 'stale', project_id: 'p1', status: 'running', started_at: iso(300_000), worker_heartbeat_at: iso(300_000) },
      // Missing heartbeat: the recovery query reclaims it (`is.null` branch).
      { id: 'no-heartbeat', project_id: 'p1', status: 'running', started_at: iso(30_000) },
      // Just inside the threshold (5s margin so a few ms of clock drift
      // between fixture creation and the snapshot cannot flip the class).
      { id: 'near-boundary-fresh', project_id: 'p1', status: 'running', started_at: iso(120_000), worker_heartbeat_at: iso(WORKER_HEARTBEAT_STALE_MS - 5_000) },
      { id: 'another-fresh', project_id: 'p1', status: 'running', started_at: iso(5_000), worker_heartbeat_at: iso(2000) },
    ]
    const snapshot = await collectQueueDiagnostics(['p1'])
    expect(snapshot.running.total).toBe(5)
    expect(snapshot.running.sampled).toBe(false)
    expect(snapshot.running.withFreshHeartbeat).toBe(3)
    expect(snapshot.running.withStaleHeartbeat).toBe(2)
    // Production orders the scan oldest-started-first (pinned on the service
    // source below); the fake preserves fixture order, so the surfaced
    // marker is the first fixture row's started_at.
    expect(snapshot.running.oldestStartedAt).toBe(iso(60_000))
    expect(serviceSource).toContain(".order('started_at', { ascending: true })")
  })

  test('dead-letter totals break down by reason code with an other bucket and latest finish', async () => {
    rowsByTable[TABLES.executions] = [
      {
        id: 'dl-latest',
        project_id: 'p1',
        status: 'failed',
        dead_letter_reason: DEAD_LETTER_REASON_QUEUE_REPUBLISH,
        finished_at: iso(1_000),
      },
      {
        id: 'dl-older',
        project_id: 'p1',
        status: 'failed',
        dead_letter_reason: DEAD_LETTER_REASON_QUEUE_REPUBLISH,
        finished_at: iso(500_000),
      },
      {
        id: 'dl-unknown-reason',
        project_id: 'p1',
        status: 'failed',
        dead_letter_reason: 'future_reason_code',
        finished_at: iso(2_000),
      },
      // A plain failure without a reason is not a dead letter.
      { id: 'plain-failure', project_id: 'p1', status: 'failed' },
    ]
    const snapshot = await collectQueueDiagnostics(['p1'])
    expect(snapshot.deadLetters.total).toBe(3)
    expect(snapshot.deadLetters.byReason[DEAD_LETTER_REASON_QUEUE_REPUBLISH]).toBe(2)
    expect(snapshot.deadLetters.byReason.other).toBe(1)
    // Fixture is ordered with the latest finish first (production orders by
    // finished_at descending; the fake preserves fixture order).
    expect(snapshot.deadLetters.latestFinishedAt).toBe(iso(1_000))
  })

  test('a database failure rejects loudly instead of reporting misleading zeros', async () => {
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = () => {
      throw new Error('database unreachable')
    }
    let raised: unknown = null
    try {
      await collectQueueDiagnostics(['p1'])
    } catch (error) {
      raised = error
    }
    expect(raised).toBeInstanceOf(Error)
    expect((raised as Error).message).toBe('Queue diagnostics query failed')
  })
})

// ── Service source contracts ────────────────────────────────────────────────

describe('queue diagnostics service contracts', () => {
  test('the service is read-only: no update, insert or delete anywhere', () => {
    expect(serviceSource).not.toContain('.update(')
    expect(serviceSource).not.toContain('.insert(')
    expect(serviceSource).not.toContain('.delete(')
  })

  test('the service never reads trigger payloads or decodes sealed errors', () => {
    expect(serviceSource).not.toContain('trigger_data')
    expect(serviceSource).not.toContain('decodeSensitiveField')
    // Only counts, codes and timestamps are selected.
    expect(serviceSource).toContain("select('id', { count: 'exact', head: true })")
    expect(serviceSource).toContain("select('created_at,queue_deferred_at,queue_republish_count')")
    expect(serviceSource).toContain("select('started_at,worker_heartbeat_at')")
    expect(serviceSource).toContain("select('finished_at')")
  })

  test('dead-letter reasons come from the shared fairness constant (single source of truth)', () => {
    expect(serviceSource).toContain("import { DEAD_LETTER_REASON_QUEUE_REPUBLISH, maxQueueRepublishAttempts } from './execution-queue-fairness'")
  })

  test('the stale-heartbeat threshold mirrors the worker reclaim rule and both are pinned', () => {
    expect(serviceSource).toContain('WORKER_HEARTBEAT_STALE_MS = 120_000')
    expect(workerSource).toContain('const STALE_RUNNING_EXECUTION_LEASE_MS = 120_000')
    // Membership mirrors the reclaim query: missing heartbeat is stale.
    expect(workerSource).toContain("worker_heartbeat_at.is.null")
  })

  test('per-row scans are bounded so the snapshot cannot read unbounded row sets', () => {
    expect(serviceSource).toContain('.range(0, QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT - 1)')
    expect(serviceSource).toContain('sampled: statusCounts.pending > QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT')
    expect(serviceSource).toContain('sampled: statusCounts.running > QUEUE_DIAGNOSTICS_ROW_SCAN_LIMIT')
  })

  test('unknown statuses and unknown dead-letter reasons surface in other buckets', () => {
    expect(serviceSource).toContain('statusCounts.other = Math.max(0, total - knownTotal)')
    expect(serviceSource).toContain('byReason.other = Math.max(0, deadLetterTotal - knownDeadLetters)')
  })
})

// ── Route source contract ───────────────────────────────────────────────────

describe('queue diagnostics route contract', () => {
  test('the endpoint is org-scoped through the shared project resolver', () => {
    expect(routeSource).toContain('getOrgProjectIds(ctx.orgId)')
    expect(routeSource).toContain('collectQueueDiagnostics(projectIds)')
  })

  test('optional project narrowing rejects projects outside the organization', () => {
    expect(routeSource).toContain("searchParams.get('project_id')")
    expect(routeSource).toContain("projectIds.includes(requestedProject)")
    expect(routeSource).toContain('forbidden(')
    expect(routeSource).toContain('collectQueueDiagnostics([requestedProject])')
  })

  test('the route has no direct database access and no payload surface', () => {
    expect(routeSource).not.toContain('supabaseAdmin')
    expect(routeSource).not.toContain('trigger_data')
    expect(routeSource).not.toContain('decodeSensitiveField')
  })
})

// ── CI wiring contract ──────────────────────────────────────────────────────

describe('0101 queue fairness SQL suite stays reachable', () => {
  test('the fairness SQL regression suite is wired into the disposable-database harnesses', () => {
    expect(ciSource).toContain('scripts/test-disposable-db.mjs') // CI delegates to the canonical harness; the file list is asserted against it
    expect(disposableDbSource).toContain('supabase/tests/0101_execution_queue_fairness.sql')
  })
})
