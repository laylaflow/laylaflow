// Phase 2 work package 2.4 — Queue and worker reliability: per-organization
// fairness and concurrency ceilings, backpressure vs poison-job handling, and
// dead-letter visibility (docs/PHASE_2_ADVANCED_AUTOMATION.md 2.4,
// docs/REMAINING_WORK_ALL_PHASES.md).
//
// Layers covered:
// - ceiling resolution (plan map, operator override, fail-closed on lookups)
// - durable bookkeeping (deferral marker, optimistic republish counter)
// - terminal dead-lettering guarded to still-pending rows
// - worker claim path + recovery loop (source-contract style, matching
//   tests 67/74/166)
// - migration 0110 contract (columns, claim_execution ceiling parameter)
// - dead-letter visibility route contract (org-scoped, redacted, no payloads)
import { describe, expect, test, beforeEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  ORG_CONCURRENCY_CEILINGS,
  DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS,
  RECENT_QUEUE_DEFER_WINDOW_MS,
  DEAD_LETTER_REASON_QUEUE_REPUBLISH,
  resolveOrgConcurrencyCeiling,
  maxQueueRepublishAttempts,
  getOrgConcurrencyCeilingForProject,
  noteQueueDeferral,
  incrementQueueRepublishCount,
  deadLetterExecution,
  __resetQueueFairnessCachesForTests,
} from '@/services/execution-queue-fairness'
import { decodeSensitiveField } from '@/services/data-encryption'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const root = process.cwd()
const workerSource = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
const migrationSource = fs.readFileSync(path.join(root, 'supabase/migrations/0110_execution_queue_fairness.sql'), 'utf8')
const routeSource = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/dead-letters/route.ts'), 'utf8')

// ── Ceiling resolution ───────────────────────────────────────────────────────

describe('per-organization concurrency ceilings', () => {
  test('every plan has a defined ceiling entry and the defaults are documented', () => {
    expect(ORG_CONCURRENCY_CEILINGS.free).toBe(3)
    expect(ORG_CONCURRENCY_CEILINGS.pro).toBe(25)
    expect(ORG_CONCURRENCY_CEILINGS.enterprise).toBeNull()
  })

  test('the plan ceiling applies without an operator override', () => {
    const previous = process.env.EXECUTION_ORG_MAX_RUNNING
    delete process.env.EXECUTION_ORG_MAX_RUNNING
    try {
      expect(resolveOrgConcurrencyCeiling('free')).toBe(3)
      expect(resolveOrgConcurrencyCeiling('pro')).toBe(25)
      expect(resolveOrgConcurrencyCeiling('enterprise')).toBeNull()
    } finally {
      if (previous === undefined) delete process.env.EXECUTION_ORG_MAX_RUNNING
      else process.env.EXECUTION_ORG_MAX_RUNNING = previous
    }
  })

  test('EXECUTION_ORG_MAX_RUNNING overrides every plan including enterprise', () => {
    const previous = process.env.EXECUTION_ORG_MAX_RUNNING
    process.env.EXECUTION_ORG_MAX_RUNNING = '7'
    try {
      expect(resolveOrgConcurrencyCeiling('free')).toBe(7)
      expect(resolveOrgConcurrencyCeiling('enterprise')).toBe(7)
    } finally {
      if (previous === undefined) delete process.env.EXECUTION_ORG_MAX_RUNNING
      else process.env.EXECUTION_ORG_MAX_RUNNING = previous
    }
  })

  test('an invalid override is ignored instead of clamping the platform shut', () => {
    const previous = process.env.EXECUTION_ORG_MAX_RUNNING
    process.env.EXECUTION_ORG_MAX_RUNNING = 'not-a-number'
    try {
      expect(resolveOrgConcurrencyCeiling('pro')).toBe(25)
    } finally {
      if (previous === undefined) delete process.env.EXECUTION_ORG_MAX_RUNNING
      else process.env.EXECUTION_ORG_MAX_RUNNING = previous
    }
  })

  test('the republish limit defaults high and accepts only sane overrides', () => {
    const previous = process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT
    delete process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT
    try {
      expect(maxQueueRepublishAttempts()).toBe(DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS)
      process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT = '31'
      expect(maxQueueRepublishAttempts()).toBe(31)
      process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT = '5'
      expect(maxQueueRepublishAttempts()).toBe(DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS)
    } finally {
      if (previous === undefined) delete process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT
      else process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT = previous
    }
  })
})

// ── Ceiling lookup through the database ─────────────────────────────────────

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  ;(supabaseAdmin as unknown as { from: unknown }).from = createFakeSupabaseFrom(rowsByTable)
  __resetQueueFairnessCachesForTests()
}

describe('getOrgConcurrencyCeilingForProject', () => {
  beforeEach(resetFixtures)

  test('an active pro organization gets the pro ceiling', async () => {
    rowsByTable[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }]
    rowsByTable[TABLES.organizations] = [{ id: 'org-1', plan: 'pro', subscription_status: 'active' }]
    expect(await getOrgConcurrencyCeilingForProject('proj-1')).toBe(25)
  })

  test('a lapsed paid subscription falls back to the free ceiling', async () => {
    rowsByTable[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }]
    rowsByTable[TABLES.organizations] = [{
      id: 'org-1', plan: 'pro', subscription_status: 'cancelled', current_period_end: '2000-01-01T00:00:00.000Z',
    }]
    expect(await getOrgConcurrencyCeilingForProject('proj-1')).toBe(3)
  })

  test('an enterprise organization is unlimited', async () => {
    rowsByTable[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }]
    rowsByTable[TABLES.organizations] = [{ id: 'org-1', plan: 'enterprise', subscription_status: 'active' }]
    expect(await getOrgConcurrencyCeilingForProject('proj-1')).toBeNull()
  })

  test('an unknown project is rejected instead of treated as unlimited', async () => {
    await expect(getOrgConcurrencyCeilingForProject('missing-project')).rejects.toThrow('Project organization could not be verified')
  })

  test('a project ownership lookup failure is rejected instead of bypassing the ceiling', async () => {
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = (_table: string) => {
      throw new Error('database unreachable')
    }
    await expect(getOrgConcurrencyCeilingForProject('proj-1')).rejects.toThrow('Organization ownership is temporarily unavailable')
  })

  test('an effective-plan lookup failure is rejected instead of treated as unlimited', async () => {
    rowsByTable[TABLES.projects] = [{ id: 'proj-plan-failure', org_id: 'org-plan-failure' }]
    const base = createFakeSupabaseFrom(rowsByTable)
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = (table: string) => {
      if (table === TABLES.organizations) throw new Error('plan database unavailable')
      return base(table)
    }
    await expect(getOrgConcurrencyCeilingForProject('proj-plan-failure')).rejects.toThrow('Organization execution policy is temporarily unavailable')
  })

  test('lookups are cached so repeated claims do not re-query the same org', async () => {
    rowsByTable[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }]
    rowsByTable[TABLES.organizations] = [{ id: 'org-1', plan: 'pro', subscription_status: 'active' }]
    expect(await getOrgConcurrencyCeilingForProject('proj-1')).toBe(25)

    let fromCalls = 0
    const base = createFakeSupabaseFrom(rowsByTable)
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = (table: string) => {
      fromCalls += 1
      return base(table)
    }
    expect(await getOrgConcurrencyCeilingForProject('proj-1')).toBe(25)
    expect(fromCalls).toBe(0)
  })
})

// ── Durable bookkeeping ─────────────────────────────────────────────────────

describe('queue deferral marker', () => {
  beforeEach(resetFixtures)

  test('the deferral window spans several recovery cycles so ceiling waits never count', () => {
    // Recovery cadence is 60s; the window must cover many cycles of a
    // saturated organization before a row can ever be counted as poison.
    expect(RECENT_QUEUE_DEFER_WINDOW_MS).toBeGreaterThanOrEqual(15 * 60_000)
  })

  test('a still-pending row is marked as deferred for the recovery loop', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending' }]
    await noteQueueDeferral('exec-1')
    const row = rowsByTable[TABLES.executions][0]
    expect(typeof row.queue_deferred_at).toBe('string')
    expect(Number.isFinite(Date.parse(String(row.queue_deferred_at)))).toBe(true)
  })

  test('a claimed row is never marked (the guard protects running state)', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running' }]
    await noteQueueDeferral('exec-1')
    expect(rowsByTable[TABLES.executions][0].queue_deferred_at).toBeUndefined()
  })
})

describe('bounded republish counting', () => {
  beforeEach(resetFixtures)

  test('a still-pending row counts exactly one cycle past its observed count', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending', queue_republish_count: 4 }]
    expect(await incrementQueueRepublishCount('exec-1', 4)).toBe(true)
    expect(rowsByTable[TABLES.executions][0].queue_republish_count).toBe(5)
  })

  test('an optimistic guard prevents overlapping scans from regressing the counter', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending', queue_republish_count: 5 }]
    expect(await incrementQueueRepublishCount('exec-1', 4)).toBe(false)
    expect(rowsByTable[TABLES.executions][0].queue_republish_count).toBe(5)
  })

  test('a claimed or terminal row is never counted', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running', queue_republish_count: 0 }]
    expect(await incrementQueueRepublishCount('exec-1', 0)).toBe(false)
    expect(rowsByTable[TABLES.executions][0].queue_republish_count).toBe(0)
  })

  test('invalid observations are rejected without touching the row', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'pending', queue_republish_count: 0 }]
    expect(await incrementQueueRepublishCount('exec-1', -1)).toBe(false)
    expect(await incrementQueueRepublishCount('exec-1', Number.NaN)).toBe(false)
    expect(rowsByTable[TABLES.executions][0].queue_republish_count).toBe(0)
  })
})

// ── Terminal dead-lettering ─────────────────────────────────────────────────

describe('deadLetterExecution', () => {
  beforeEach(resetFixtures)

  test('a stuck pending row becomes a failed dead-letter with a sealed reason code', async () => {
    rowsByTable[TABLES.executions] = [{
      id: 'exec-1',
      status: 'pending',
      worker_lease_id: 'lease-1',
      worker_heartbeat_at: new Date().toISOString(),
      queue_republish_count: DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS,
    }]
    expect(await deadLetterExecution('exec-1')).toBe(true)
    const row = rowsByTable[TABLES.executions][0]
    expect(row.status).toBe('failed')
    expect(row.dead_letter_reason).toBe(DEAD_LETTER_REASON_QUEUE_REPUBLISH)
    expect(row.worker_lease_id).toBeNull()
    expect(row.worker_heartbeat_at).toBeNull()
    expect(typeof row.finished_at).toBe('string')
    const decoded = decodeSensitiveField('executions', 'error', row.error) as { message?: string; code?: string }
    expect(decoded.code).toBe('QUEUE_REPUBLISH_LIMIT')
    expect(String(decoded.message)).toContain('Replay')
    // The sealed error message never echoes queue payloads.
    expect(JSON.stringify(row.error)).not.toContain('trigger_data')
  })

  test('a row that left the pending state is never dead-lettered', async () => {
    rowsByTable[TABLES.executions] = [{ id: 'exec-1', status: 'running' }]
    expect(await deadLetterExecution('exec-1')).toBe(false)
    expect(rowsByTable[TABLES.executions][0].status).toBe('running')
    expect(rowsByTable[TABLES.executions][0].dead_letter_reason).toBeUndefined()
  })

  test('an unknown execution reports false instead of throwing', async () => {
    expect(await deadLetterExecution('missing-exec')).toBe(false)
  })
})

// ── Worker integration (source contracts) ───────────────────────────────────

const claimStart = workerSource.indexOf('async function handleExecutionJob')
const claimEnd = workerSource.indexOf('const SCHEDULE_SCAN_INTERVAL_MS', claimStart)
const claimSlice = workerSource.slice(claimStart, claimEnd)
const recoveryStart = workerSource.indexOf('async function recoverPendingExecutions')
const recoveryEnd = workerSource.indexOf('async function runAiBudgetReconciliationSweep', recoveryStart)
const recoverySlice = workerSource.slice(recoveryStart, recoveryEnd)

describe('worker claim path ceiling wiring (source contract)', () => {
  test('only fresh claims of pending rows carry a ceiling', () => {
    expect(claimSlice).toContain("if (String(execution.status) === 'pending')")
    expect(claimSlice).toContain('getOrgConcurrencyCeilingForProject(String(execution.project_id))')
    expect(claimSlice).toContain('let orgConcurrencyCeiling: number | null = null')
  })

  test('the ceiling parameter is omitted only for a verified unlimited plan', () => {
    expect(claimSlice).toContain("...(orgConcurrencyCeiling !== null ? { p_max_org_running: orgConcurrencyCeiling } : {}),")
  })

  test('a policy lookup failure records a deferral and exits before claiming', () => {
    const lookup = claimSlice.indexOf('getOrgConcurrencyCeilingForProject')
    const policyCatch = claimSlice.indexOf('catch (policyError)', lookup)
    const defer = claimSlice.indexOf('await noteQueueDeferral(executionId)', policyCatch)
    const claim = claimSlice.indexOf("rpc('claim_execution'")
    expect(policyCatch).toBeGreaterThan(lookup)
    expect(defer).toBeGreaterThan(policyCatch)
    expect(claim).toBeGreaterThan(defer)
    expect(claimSlice.slice(policyCatch, claim)).toContain('return')
  })

  test('a declined claim records the deferral only for still-pending rows', () => {
    expect(claimSlice).toContain('await noteQueueDeferral(executionId)')
    const declineStart = claimSlice.indexOf('if (!claimResult)')
    const declineSlice = claimSlice.slice(declineStart, claimSlice.indexOf('}', claimSlice.indexOf('logger.info', declineStart)))
    expect(declineSlice).toContain("String(execution.status) === 'pending'")
    expect(declineSlice).toContain('noteQueueDeferral')
  })

  test('stale-lease reclaim never resolves a ceiling (recovery must not be blocked)', () => {
    // The ceiling lookup block and the running-row early-exit ordering prove
    // that running rows skip the ceiling entirely.
    const statusExit = claimSlice.indexOf("['completed', 'failed', 'cancelled', 'timeout', 'waiting']")
    const ceilingLookup = claimSlice.indexOf('getOrgConcurrencyCeilingForProject')
    expect(statusExit).toBeGreaterThan(-1)
    expect(ceilingLookup).toBeGreaterThan(statusExit)
  })
})

describe('recovery loop bounded republish (source contract)', () => {
  test('the scan reads the webhook source identity for reservation-aware recovery', () => {
    expect(recoverySlice).toContain('source_webhook_id')
    expect(recoverySlice).toContain("source_webhook_id, status')")
    expect(recoverySlice).toContain(".from('webhook_deliveries')")
    expect(recoverySlice).toContain(".in('execution_id', webhookRecoveryIds)")
    expect(recoverySlice).toContain(".in('reservation_token', webhookRecoveryIds)")
    expect(recoverySlice).toContain('reservation_token')
    expect(recoverySlice).toContain('new Set([row.execution_id, row.reservation_token])')
    expect(recoverySlice).toContain('webhookDeliveryLookupFailed')
    expect(recoverySlice).toContain("delivery.status !== 'queued'")
    expect(recoverySlice).toContain("supabaseAdmin.rpc('attach_webhook_delivery'")
    expect(recoverySlice).toContain("supabaseAdmin.rpc('finish_webhook_delivery'")
    expect(recoverySlice).toContain("String(execution.status) !== 'pending'")
    expect(recoverySlice).toContain("String(execution.source_webhook_id || '') !== String(row.webhook_id)")
    expect(recoverySlice).toContain("String(row.status) !== 'pending'")
    expect(recoverySlice).toContain("row.execution_id !== null && String(row.execution_id) !== reservationToken")
    expect(recoverySlice).toContain("if (row.execution_id === null)")
    expect(recoverySlice).toContain("row.status = 'queued'")
    expect(recoverySlice).toContain('ambiguousWebhookDeliveryIds')
    const deliveryGate = recoverySlice.indexOf("delivery.status !== 'queued'")
    const deadLetter = recoverySlice.indexOf('republishCount >= maxQueueRepublishAttempts()')
    const requeue = recoverySlice.indexOf('await requeue(executionQueueFor(triggeredBy, triggerData), executionId, jobData)')
    expect(deliveryGate).toBeGreaterThan(-1)
    expect(deliveryGate).toBeLessThan(deadLetter)
    expect(deliveryGate).toBeLessThan(requeue)
  })

  test('the scan reads the durable poison and deferral columns', () => {
    expect(recoverySlice).toContain('queue_republish_count, queue_deferred_at')
  })

  test('the dead-letter branch runs before requeue and respects the deferral window', () => {
    expect(recoverySlice).toContain('RECENT_QUEUE_DEFER_WINDOW_MS')
    expect(recoverySlice).toContain('republishCount >= maxQueueRepublishAttempts()')
    expect(recoverySlice).toContain('await deadLetterExecution(executionId)')
    const deadLetterIndex = recoverySlice.indexOf('republishCount >= maxQueueRepublishAttempts()')
    const requeueIndex = recoverySlice.indexOf('await requeue(executionQueueFor(triggeredBy, triggerData), executionId, jobData)')
    expect(deadLetterIndex).toBeGreaterThan(-1)
    expect(requeueIndex).toBeGreaterThan(deadLetterIndex)
  })

  test('recently deferred rows are republished without counting (backpressure is not poison)', () => {
    expect(recoverySlice).toContain('if (!recentlyDeferred) {')
    expect(recoverySlice).toContain('await incrementQueueRepublishCount(executionId, republishCount)')
  })

  test('a failed requeue is never counted (transient queue outages do not dead-letter)', () => {
    const incrementIndex = recoverySlice.indexOf('await incrementQueueRepublishCount(executionId, republishCount)')
    const requeueIndex = recoverySlice.indexOf('await requeue(executionQueueFor(triggeredBy, triggerData), executionId, jobData)')
    const catchIndex = recoverySlice.indexOf('} catch (recoveryError)', requeueIndex)
    expect(incrementIndex).toBeGreaterThan(requeueIndex)
    expect(incrementIndex).toBeLessThan(catchIndex)
  })

  test('overlapping recovery scans are guarded like the AI budget sweep', () => {
    expect(workerSource).toContain('pendingRecoveryInFlight')
    expect(workerSource).toContain('let aiBudgetReconciliationInFlight = false')
  })
})

// ── Migration contract ──────────────────────────────────────────────────────

describe('migration 0110 contract', () => {
  test('adds the durable poison/backpressure columns to executions', () => {
    expect(migrationSource).toContain('alter table executions add column if not exists queue_republish_count integer not null default 0')
    expect(migrationSource).toContain('alter table executions add column if not exists queue_deferred_at timestamptz')
    expect(migrationSource).toContain('alter table executions add column if not exists dead_letter_reason text')
  })

  test('recreates claim_execution with an optional ceiling parameter', () => {
    expect(migrationSource).toContain('create or replace function public.claim_execution(')
    expect(migrationSource).toContain('p_max_org_running integer default null')
    expect(migrationSource).toContain("current_execution.status = 'pending'")
    expect(migrationSource).toContain('pg_advisory_xact_lock')
    expect(migrationSource).toContain("e.status = 'running'")
  })

  test('drops the superseded three-argument identity and re-grants service_role', () => {
    expect(migrationSource).toContain('drop function if exists public.claim_execution(text, uuid, integer);')
    expect(migrationSource).toContain('grant execute on function public.claim_execution(text, uuid, integer, integer) to service_role;')
    expect(migrationSource).toContain('revoke all on function public.claim_execution(text, uuid, integer, integer) from anon;')
  })

  test('indexes dead-lettered executions for the visibility endpoint', () => {
    expect(migrationSource).toContain('idx_executions_dead_letter')
    expect(migrationSource).toContain('where dead_letter_reason is not null')
  })
})

// ── Dead-letter visibility route ────────────────────────────────────────────

describe('dead-letter visibility route contract', () => {
  test('lists dead letters org-scoped and reason-filtered', () => {
    expect(routeSource).toContain('getOrgProjectIds(ctx.orgId)')
    expect(routeSource).toContain(".not('dead_letter_reason', 'is', null)")
    expect(routeSource).toContain('dead_letter_reason,queue_republish_count,queue_deferred_at')
  })

  test('never exposes trigger payloads and redacts the sealed error', () => {
    expect(routeSource).not.toContain('trigger_data')
    expect(routeSource).toContain('redactSensitive(decodeSensitiveField(\'executions\', \'error\', row.error))')
  })

  test('orders by termination time for operator triage', () => {
    expect(routeSource).toContain(".order('finished_at', { ascending: false })")
  })
})
