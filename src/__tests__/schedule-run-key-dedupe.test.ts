/**
 * A scheduled cron occurrence must produce at most one execution, even when the worker
 * crashed after the execution row was written but before it committed the schedule.
 *
 * The worker retries that occurrence with the same schedule_run_key. The unique index
 * rejects the second insert (23505), and startExecution must return the execution that
 * already exists instead of creating or failing.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { startExecution } from '@/services/execution-engine'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const KEY = 'schedule:sched-1:2026-12-17T08:00:00.000Z'
const definition = { nodes: [{ id: 'start', type: 'manual_trigger', data: {} }], edges: [] }
const rowsByTable: Record<string, FakeRow[]> = {}
const realFrom = (supabaseAdmin as unknown as { from: unknown }).from

/** Makes every insert into executions fail with a unique violation, as the real index does. */
function withUniqueViolationOnExecutions() {
  const base = createFakeSupabaseFrom(rowsByTable)
  ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = ((table: string) => {
    const builder = (base as unknown as (t: string) => Record<string, unknown>)(table)
    if (table !== TABLES.executions) return builder
    return {
      ...builder,
      insert: () => Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }),
    }
  }) as never
}

function resetFixtures(existingScheduledRuns: FakeRow[]) {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  rowsByTable[TABLES.workflows] = [{
    id: 'wf-sched', project_id: 'project-sched', is_active: true, is_valid: true, definition, version: 1,
  }]
  rowsByTable[TABLES.organizations] = [{ id: 'org-sched', settings: {} }]
  rowsByTable[TABLES.projects] = [{ id: 'project-sched', org_id: 'org-sched' }]
  rowsByTable[TABLES.executions] = existingScheduledRuns
}

const scheduledRequest = {
  workflowId: 'wf-sched',
  projectId: 'project-sched',
  triggeredBy: 'schedule',
  triggerData: { scheduleId: 'sched-1' },
  workflowDefinition: definition as never,
  background: true,
  requireActive: true,
  scheduleRunKey: KEY,
}

describe('scheduled occurrence dedupe after a crash', () => {
  beforeEach(() => resetFixtures([{ id: 'exec-already-created', schedule_run_key: KEY, status: 'pending' }]))
  afterEach(() => { (supabaseAdmin as unknown as { from: unknown }).from = realFrom })

  test('a retry of an occurrence that already has an execution returns that execution', async () => {
    withUniqueViolationOnExecutions()
    const id = await startExecution(scheduledRequest)
    expect(id).toBe('exec-already-created')
    expect(rowsByTable[TABLES.executions]).toHaveLength(1)
  })

  test('a unique violation with no matching run is reported, not silently swallowed', async () => {
    resetFixtures([])
    withUniqueViolationOnExecutions()
    await expect(startExecution(scheduledRequest)).rejects.toThrow(/Failed to create execution/)
  })
})
