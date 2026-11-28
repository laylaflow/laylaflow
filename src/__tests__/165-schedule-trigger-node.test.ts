// P0-1: Schedule/Cron Trigger — canvas node wiring tests.
//
// The schedule_trigger node type reuses the pre-existing scheduling
// infrastructure: the workflow_schedules table (migrations 0027/0028/0031),
// the cron parser (src/services/cron.ts) and the execution worker's
// claim_due_schedules loop. These tests cover the additive surface:
// - node executor registration + output shape
// - trigger recognition in the canvas graph + definition schema
// - schedule-trigger-to-workflow_schedules sync service
//   (real service, supabaseAdmin.from monkey-patched to the in-memory fixture)
import { describe, it, expect, beforeEach } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { get as getExecutor } from '@/services/node-executor-registry'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { getNodeTypeConfig } from '@/lib/node-config'
import {
  extractScheduleTriggerNode,
  syncScheduleTriggerForWorkflow,
} from '@/services/schedule-trigger-sync'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
}

function scheduleNode(overrides: Record<string, unknown> = {}) {
  return {
    id: 'node-sched-1',
    type: 'schedule_trigger',
    position: { x: 0, y: 0 },
    data: { label: 'Schedule Trigger', cron: '0 9 * * *', timezone: 'UTC', enabled: true, ...overrides },
  }
}

describe('schedule_trigger node registration', () => {
  it('has a registered executor under type schedule_trigger', () => {
    const executor = getExecutor('schedule_trigger')
    expect(executor).toBeDefined()
    expect(executor!.type).toBe('schedule_trigger')
  })

  it('surfaces schedule trigger data and flags the run as scheduled', async () => {
    const executor = getExecutor('schedule_trigger')!
    const result = await executor.execute({
      node: { id: 'node-sched-1', type: 'schedule_trigger', data: {} },
      context: { triggerData: { scheduleId: 'sch-123', scheduledAt: '2026-01-01T09:00:00.000Z' } },
    })
    expect(result.output.scheduled).toBe(true)
    expect(result.output.scheduleId).toBe('sch-123')
    expect(result.output.scheduledAt).toBe('2026-01-01T09:00:00.000Z')
    expect(result.output.trigger).toEqual({ scheduleId: 'sch-123', scheduledAt: '2026-01-01T09:00:00.000Z' })
    expect(result.error).toBeUndefined()
  })

  it('does not crash when trigger data is absent', async () => {
    const executor = getExecutor('schedule_trigger')!
    const result = await executor.execute({
      node: { id: 'node-sched-1', type: 'schedule_trigger', data: {} },
      context: {},
    })
    expect(result.output.scheduled).toBe(true)
    expect(result.output.trigger).toEqual({})
    expect(result.output.scheduleId).toBeUndefined()
  })
})

describe('schedule_trigger graph + schema recognition', () => {
  it('is treated as a trigger node type by the canvas graph', () => {
    expect(isTriggerNodeType('schedule_trigger')).toBe(true)
  })

  it('is accepted by the workflow definition schema', () => {
    const parsed = WorkflowDefinitionSchema.safeParse({ nodes: [scheduleNode()], edges: [] })
    expect(parsed.success).toBe(true)
  })

  it('is exposed in the node palette config', () => {
    const config = getNodeTypeConfig('schedule_trigger')
    expect(config).toBeDefined()
    expect(config!.label).toBe('Schedule Trigger')
    expect(config!.defaultData.cron).toBe('0 9 * * *')
    expect(config!.outputs).toContain('trigger')
  })
})

describe('extractScheduleTriggerNode', () => {
  it('finds the schedule trigger node and normalizes data', () => {
    const node = extractScheduleTriggerNode({ nodes: [scheduleNode()] })
    expect(node).toEqual({ nodeId: 'node-sched-1', cron: '0 9 * * *', timezone: 'UTC', enabled: true })
  })

  it('defaults timezone to UTC and enabled to true', () => {
    const node = extractScheduleTriggerNode({
      nodes: [{ id: 'n1', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '*/5 * * * *' } }],
    })
    expect(node).toEqual({ nodeId: 'n1', cron: '*/5 * * * *', timezone: 'UTC', enabled: true })
  })

  it('returns null for definitions without a schedule trigger node', () => {
    expect(extractScheduleTriggerNode({ nodes: [], edges: [] })).toBeNull()
    expect(extractScheduleTriggerNode({
      nodes: [{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
    })).toBeNull()
    expect(extractScheduleTriggerNode(null)).toBeNull()
  })
})

describe('syncScheduleTriggerForWorkflow', () => {
  beforeEach(resetFixtures)

  it('is a strict no-op for workflows without a schedule trigger node', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1', orgId: 'org-1', definition: { nodes: [], edges: [] },
    })
    expect(result.synced).toBe(false)
    expect(result.warnings).toEqual([])
    expect(rowsByTable[TABLES.workflow_schedules]).toBeUndefined()
  })

  it('creates a schedule row from a valid schedule trigger node', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: { nodes: [scheduleNode()], edges: [] },
      userId: 'user-1',
    })
    expect(result.synced).toBe(true)
    expect(result.scheduleId).toMatch(/^sch-/)
    expect(result.warnings).toEqual([])
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row.id).toBe(result.scheduleId)
    expect(row.workflow_id).toBe('wf-1')
    expect(row.org_id).toBe('org-1')
    expect(row.cron).toBe('0 9 * * *')
    expect(row.timezone).toBe('UTC')
    expect(row.enabled).toBe(true)
    expect(row.created_by).toBe('user-1')
    expect(typeof row.next_run_at).toBe('string')
    expect(Date.parse(String(row.next_run_at))).toBeGreaterThan(Date.now() - 60_000)
  })

  it('preserves the schedule id on re-validation and updates the row', async () => {
    rowsByTable[TABLES.workflow_schedules] = [{
      id: 'sch-existing',
      workflow_id: 'wf-1',
      org_id: 'org-1',
      cron: '0 9 * * *',
      timezone: 'UTC',
      enabled: true,
      next_run_at: new Date().toISOString(),
    }]
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: { nodes: [scheduleNode({ cron: '*/15 * * * *', timezone: 'Africa/Lagos' })], edges: [] },
    })
    expect(result.synced).toBe(true)
    expect(result.scheduleId).toBe('sch-existing')
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe('sch-existing')
    expect(rows[0].cron).toBe('*/15 * * * *')
    expect(rows[0].timezone).toBe('Africa/Lagos')
    expect(rows[0].created_by).toBeUndefined()
  })

  it('warns and does not write when the cron expression is invalid', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: { nodes: [scheduleNode({ cron: 'not a cron' })], edges: [] },
    })
    expect(result.synced).toBe(false)
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('invalid')
    expect(rowsByTable[TABLES.workflow_schedules]).toBeUndefined()
  })

  it('warns and does not write when the timezone is invalid', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: { nodes: [scheduleNode({ timezone: 'Mars/Olympus' })], edges: [] },
    })
    expect(result.synced).toBe(false)
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('timezone')
    expect(rowsByTable[TABLES.workflow_schedules]).toBeUndefined()
  })

  it('syncs a disabled node as an enabled=false schedule without a next run', async () => {
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-1',
      orgId: 'org-1',
      definition: { nodes: [scheduleNode({ enabled: false })], edges: [] },
    })
    expect(result.synced).toBe(true)
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows).toHaveLength(1)
    expect(rows[0].enabled).toBe(false)
    expect(rows[0].next_run_at).toBeNull()
  })

  it('does not disable REST-managed schedules when another workflow has no node', async () => {
    rowsByTable[TABLES.workflow_schedules] = [{
      id: 'sch-rest-managed',
      workflow_id: 'wf-other',
      org_id: 'org-1',
      cron: '0 * * * *',
      timezone: 'UTC',
      enabled: true,
      next_run_at: new Date().toISOString(),
    }]
    const result = await syncScheduleTriggerForWorkflow({
      workflowId: 'wf-plain',
      orgId: 'org-1',
      definition: { nodes: [{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }], edges: [] },
    })
    expect(result.synced).toBe(false)
    const rows = rowsByTable[TABLES.workflow_schedules] || []
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe('sch-rest-managed')
    expect(rows[0].enabled).toBe(true)
  })
})
