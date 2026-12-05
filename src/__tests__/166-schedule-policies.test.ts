// P0-2: Schedule policies — missed-run and overlap semantics (Phase 2
// scheduling durability work, docs/REMAINING_WORK_ALL_PHASES.md line:
// "Verify scheduling durability, timezone/DST handling, missed-run policy,
// overlap policy, and schedule edits/deletions").
//
// Layers covered:
// - cron parser DST behavior (pinned actual semantics, see comments)
// - schedule policy zod schemas
// - schedule-trigger sync pass-through of node-level policies
// - worker loop policy handling (source-contract style, matching tests 67/74)
// - migration 0109 contract (columns, defaults, claim RPC return columns)
import { describe, expect, test, beforeEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import { nextCronOccurrence } from '@/services/cron'
import { CreateScheduleSchema, UpdateScheduleSchema } from '@/lib/validations'
import {
  extractScheduleTriggerNode,
  syncScheduleTriggerForWorkflow,
} from '@/services/schedule-trigger-sync'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const root = process.cwd()
const workerSource = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
const schedulerStart = workerSource.indexOf('async function runDueSchedules')
const schedulerEnd = workerSource.indexOf('const PENDING_EXECUTION_RECOVERY_INTERVAL_MS', schedulerStart)
const scheduler = workerSource.slice(schedulerStart, schedulerEnd)
const migrationSource = fs.readFileSync(path.join(root, 'supabase/migrations/0109_schedule_policies.sql'), 'utf8')

// ── DST behavior of the existing cron parser (pinned semantics) ──────────────

describe('cron parser DST semantics (pinned actual behavior)', () => {
  test('a nonexistent local time on spring-forward day resolves to the next day occurrence', () => {
    // US spring forward 2026-03-08: 02:30 AM America/New_York does not exist
    // (clocks jump 02:00 -> 03:00 EST->EDT). The minute-scan parser finds no
    // matching zoned time that day and returns the next day's 02:30 EDT.
    const next = nextCronOccurrence('30 2 * * *', 'America/New_York', new Date('2026-03-08T06:00:00.000Z'))
    expect(next.toISOString()).toBe('2026-03-09T06:30:00.000Z')
    expect(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit' }).format(next)).toBe('02:30')
  })

  test('an ambiguous fall-back local time resolves to its earliest instant', () => {
    // US fall back 2026-11-01: 01:30 AM occurs twice (first EDT, then EST).
    // The parser returns the earliest absolute instant for the wall-clock time.
    const next = nextCronOccurrence('30 1 * * *', 'America/New_York', new Date('2026-11-01T04:45:00.000Z'))
    expect(next.toISOString()).toBe('2026-11-01T05:30:00.000Z')
    expect(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit' }).format(next)).toBe('01:30')
  })

  test('a recurring ambiguous local time fires on both wall-clock occurrences (documented semantics)', () => {
    // The parser matches wall-clock parts, so after the first 01:30 EDT the
    // scan matches the second 01:30 EST on the same fall-back day. This
    // double-fire on fall-back days is the parser's existing, documented
    // semantics — pinned here so any future change is a deliberate decision.
    const first = nextCronOccurrence('30 1 * * *', 'America/New_York', new Date('2026-11-01T04:45:00.000Z'))
    const second = nextCronOccurrence('30 1 * * *', 'America/New_York', new Date(first.getTime() + 60_000))
    expect(second.toISOString()).toBe('2026-11-01T06:30:00.000Z')
    expect(second.getTime() - first.getTime()).toBe(3_600_000)
  })

  test('a fixed-offset zone has no DST edge and returns the same wall clock daily', () => {
    const next = nextCronOccurrence('0 9 * * *', 'Africa/Lagos', new Date('2026-01-15T08:00:00.000Z'))
    expect(next.toISOString()).toBe('2026-01-16T08:00:00.000Z')
  })
})

// ── Schedule policy schemas ──────────────────────────────────────────────────

describe('schedule policy schemas', () => {
  test('CreateScheduleSchema accepts explicit policies', () => {
    const parsed = CreateScheduleSchema.safeParse({
      workflowId: 'wf-1',
      cron: '0 9 * * *',
      timezone: 'UTC',
      missedRunPolicy: 'skip_next',
      overlapPolicy: 'skip_if_running',
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.missedRunPolicy).toBe('skip_next')
      expect(parsed.data.overlapPolicy).toBe('skip_if_running')
    }
  })

  test('policies are optional and default to undefined (database defaults apply)', () => {
    const parsed = CreateScheduleSchema.safeParse({ workflowId: 'wf-1', cron: '0 9 * * *', timezone: 'UTC' })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.missedRunPolicy).toBeUndefined()
      expect(parsed.data.overlapPolicy).toBeUndefined()
    }
  })

  test('unknown policy values are rejected', () => {
    expect(CreateScheduleSchema.safeParse({ workflowId: 'wf-1', cron: '0 9 * * *', timezone: 'UTC', missedRunPolicy: 'run_all' }).success).toBe(false)
    expect(CreateScheduleSchema.safeParse({ workflowId: 'wf-1', cron: '0 9 * * *', timezone: 'UTC', overlapPolicy: 'queue' }).success).toBe(false)
  })

  test('UpdateScheduleSchema accepts policies alongside cron/timezone/enabled', () => {
    const parsed = UpdateScheduleSchema.safeParse({ cron: '*/10 * * * *', timezone: 'UTC', enabled: true, missedRunPolicy: 'run_latest', overlapPolicy: 'allow' })
    expect(parsed.success).toBe(true)
  })
})

// ── Schedule-trigger sync pass-through ───────────────────────────────────────

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
}

describe('schedule trigger sync policy pass-through', () => {
  beforeEach(resetFixtures)

  test('valid node policies are written to the schedule row on insert', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: {
        nodes: [{
          id: 'n1', type: 'schedule_trigger', position: { x: 0, y: 0 },
          data: { cron: '0 9 * * *', timezone: 'UTC', enabled: true, missedRunPolicy: 'skip_next', overlapPolicy: 'skip_if_running' },
        }],
        edges: [],
      },
    })
    expect(result.synced).toBe(true)
    expect(result.warnings).toEqual([])
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows).toHaveLength(1)
    expect(rows[0].missed_run_policy).toBe('skip_next')
    expect(rows[0].overlap_policy).toBe('skip_if_running')
  })

  test('invalid node policies produce warnings and leave policy columns unset', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: {
        nodes: [{
          id: 'n1', type: 'schedule_trigger', position: { x: 0, y: 0 },
          data: { cron: '0 9 * * *', timezone: 'UTC', enabled: true, missedRunPolicy: 'run_all', overlapPolicy: 'queue' },
        }],
        edges: [],
      },
    })
    expect(result.synced).toBe(true)
    expect(result.warnings).toHaveLength(2)
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows[0].missed_run_policy).toBeUndefined()
    expect(rows[0].overlap_policy).toBeUndefined()
  })

  test('omitted policies never overwrite an existing row policy on update', async () => {
    rowsByTable[TABLES.workflow_schedules] = [{
      id: 'sch-existing',
      workflow_id: 'wf-1',
      org_id: 'org-1',
      cron: '0 9 * * *',
      timezone: 'UTC',
      enabled: true,
      missed_run_policy: 'skip_next',
      overlap_policy: 'skip_if_running',
      next_run_at: new Date().toISOString(),
    }]
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: {
        nodes: [{ id: 'n1', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '*/5 * * * *', timezone: 'UTC' } }],
        edges: [],
      },
    })
    expect(result.synced).toBe(true)
    expect(result.warnings).toEqual([])
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows[0].cron).toBe('*/5 * * * *')
    expect(rows[0].missed_run_policy).toBe('skip_next')
    expect(rows[0].overlap_policy).toBe('skip_if_running')
  })

  test('extractScheduleTriggerNode passes raw policy strings through for validation', () => {
    const node = extractScheduleTriggerNode({
      nodes: [{ id: 'n1', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '0 9 * * *', missedRunPolicy: 'skip_next', overlapPolicy: 'allow' } }],
    })
    expect(node!.missedRunPolicy).toBe('skip_next')
    expect(node!.overlapPolicy).toBe('allow')
    const bare = extractScheduleTriggerNode({
      nodes: [{ id: 'n2', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '0 9 * * *' } }],
    })
    expect(bare!.missedRunPolicy).toBeUndefined()
    expect(bare!.overlapPolicy).toBeUndefined()
  })
})

// ── Worker loop policy handling (source contract, matches tests 67/74) ───────

describe('worker schedule policy handling (source contract)', () => {
  test('the scheduler reads both policies from the claimed schedule with behavior-preserving defaults', () => {
    expect(scheduler).toContain("String((schedule as Record<string, unknown>).missed_run_policy || 'run_latest')")
    expect(scheduler).toContain("String((schedule as Record<string, unknown>).overlap_policy || 'allow')")
  })

  test('missed-run skip happens after the workflow activity guard and before the plan-limit check', () => {
    // Draft / publish model: production serves the published snapshot, so the
    // guard is activity only — the draft's validity never silences a schedule.
    const validityGuard = scheduler.indexOf('if (!wf || !project || !wf.is_active)')
    const missedRunSkip = scheduler.indexOf("missedRunPolicy === 'skip_next' && Date.now() - Date.parse(scheduledFor) > SCHEDULE_MISSED_RUN_GRACE_MS")
    const planLimit = scheduler.indexOf('Plan run limit: over the monthly cap')
    expect(validityGuard).toBeGreaterThan(-1)
    expect(missedRunSkip).toBeGreaterThan(validityGuard)
    expect(planLimit).toBeGreaterThan(missedRunSkip)
  })

  test('overlap skip happens after the plan-limit check and before the run starts', () => {
    const overLimitCommit = scheduler.indexOf('if (limitScheduleUpdateError) throw limitScheduleUpdateError')
    const overlapSkip = scheduler.indexOf("overlapPolicy === 'skip_if_running'")
    const runKey = scheduler.indexOf('const scheduleRunKey =')
    expect(overLimitCommit).toBeGreaterThan(-1)
    expect(overlapSkip).toBeGreaterThan(overLimitCommit)
    expect(runKey).toBeGreaterThan(overlapSkip)
  })

  test('overlap detection targets this workflow\'s scheduled executions in the engine\'s active status set', () => {
    expect(scheduler).toContain(".eq('workflow_id', String(wf.id))")
    expect(scheduler).toContain(".eq('triggered_by', 'schedule')")
    expect(scheduler).toContain("SCHEDULE_ACTIVE_EXECUTION_STATUSES")
    expect(workerSource).toContain("['pending', 'running', 'interrupted', 'waiting'] as const")
  })

  test('policy skips advance next_run_at under the claim token and release the claim', () => {
    const missedRunSkip = scheduler.indexOf("missedRunPolicy === 'skip_next'")
    const missedAdvance = scheduler.indexOf("next_run_at: next.toISOString(), schedule_claimed_at: null", missedRunSkip)
    const overlapSkip = scheduler.indexOf("overlapPolicy === 'skip_if_running'")
    const overlapAdvance = scheduler.indexOf("next_run_at: next.toISOString(), schedule_claimed_at: null", overlapSkip)
    expect(missedAdvance).toBeGreaterThan(missedRunSkip)
    expect(overlapAdvance).toBeGreaterThan(overlapSkip)
    expect(scheduler.slice(missedRunSkip)).toContain(".eq('schedule_claim_token', claimToken)")
    expect(scheduler.slice(overlapSkip)).toContain(".eq('schedule_claim_token', claimToken)")
  })

  test('the default policies preserve the pre-existing behavior', () => {
    // run_latest: no skip block fires unless the policy value equals skip_next.
    expect(scheduler).toContain("missedRunPolicy === 'skip_next'")
    expect(scheduler).toContain("overlapPolicy === 'skip_if_running'")
    // Grace window constant exists with a documented value.
    expect(workerSource).toContain('const SCHEDULE_MISSED_RUN_GRACE_MS = 120_000')
  })
})

// ── Migration 0109 contract ──────────────────────────────────────────────────

describe('schedule policies migration contract', () => {
  test('adds both policy columns with behavior-preserving defaults and constrained values', () => {
    expect(migrationSource).toContain("add column if not exists missed_run_policy text not null default 'run_latest'")
    expect(migrationSource).toContain("add column if not exists overlap_policy text not null default 'allow'")
    expect(migrationSource).toContain("check (missed_run_policy in ('run_latest', 'skip_next'))")
    expect(migrationSource).toContain("check (overlap_policy in ('allow', 'skip_if_running'))")
  })

  test('the claim RPC hands the claimed schedule policies to the worker', () => {
    expect(migrationSource).toContain('missed_run_policy text, overlap_policy text')
    expect(migrationSource).toContain('s.missed_run_policy, s.overlap_policy')
    // Claim fencing from 0031 is preserved.
    expect(migrationSource).toContain('schedule_claimed_for = coalesce(s.schedule_claimed_for, s.next_run_at, now())')
    expect(migrationSource).toContain('for update skip locked')
    expect(migrationSource).toContain('service_role required')
  })
})


describe('cron stepped single-value fields', () => {
  test('a numeric base with a step expands through the field maximum', () => {
    const next = nextCronOccurrence('5/10 * * * *', 'UTC', new Date('2026-01-01T00:06:00.000Z'))
    expect(next.toISOString()).toBe('2026-01-01T00:15:00.000Z')
  })

  test('a minute field numeric step continues across the hour boundary', () => {
    const next = nextCronOccurrence('1/20 * * * *', 'UTC', new Date('2026-01-01T00:41:00.000Z'))
    expect(next.toISOString()).toBe('2026-01-01T01:01:00.000Z')
  })

  test('malformed slash syntax is rejected rather than silently normalized', () => {
    expect(() => nextCronOccurrence('*/2/3 * * * *', 'UTC', new Date('2026-01-01T00:00:00.000Z'))).toThrow('Invalid cron field syntax')
    expect(() => nextCronOccurrence('5/ * * * *', 'UTC', new Date('2026-01-01T00:00:00.000Z'))).toThrow('Invalid cron field syntax')
    expect(() => nextCronOccurrence('*/2 * * * *', 'UTC', new Date('2026-01-01T00:00:00.000Z'))).not.toThrow()
  })


  test('midnight is represented as hour zero in timezone matching', () => {
    const next = nextCronOccurrence('0 0 * * *', 'UTC', new Date('2026-01-01T23:59:00.000Z'))
    expect(next.toISOString()).toBe('2026-01-02T00:00:00.000Z')
  })

  test('restricted day-of-month and day-of-week fields use cron OR semantics', () => {
    const next = nextCronOccurrence('0 9 2 * 1', 'UTC', new Date('2026-01-01T00:00:00.000Z'))
    // Jan 2 is the requested day-of-month; Monday Jan 5 is the requested weekday.
    // Standard cron semantics run on either match when both fields are restricted.
    expect(next.toISOString()).toBe('2026-01-02T09:00:00.000Z')
  })

  test('the timezone formatter is constructed once per occurrence search', () => {
    const cronSource = fs.readFileSync(path.join(root, 'src/services/cron.ts'), 'utf8')
    expect(cronSource).toContain('formatter = new Intl.DateTimeFormat')
    expect(cronSource).toContain('zonedParts(candidate,formatter)')
    expect(cronSource.split('new Intl.DateTimeFormat').length - 1).toBe(1)
  })
})
