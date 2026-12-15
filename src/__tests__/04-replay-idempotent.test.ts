/**
 * §17 Test 4: Replay Non-Duplicate (Idempotency)
 *
 * AUDIT-008 fix: this file previously reimplemented the ID-generation and
 * replay contract locally. It now calls the real `replayExecution` /
 * `startExecution` from src/services/execution-engine.ts directly, with
 * `supabaseAdmin.from` monkey-patched to an in-memory fixture table and the
 * real (in-memory-fallback, since REDIS_URL is unset) queue-manager
 * `enqueue` left untouched — no mocking needed there since it doesn't
 * require a network connection when REDIS_URL isn't configured.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { replayExecution, startExecution } from '@/services/execution-engine'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  // The replay path now validates the execution's own persisted snapshot
  // (workflow_definition + workflow_version) rather than reading the live
  // workflow's `definition`. The fixture must therefore persist the same
  // definition snapshot on the execution row that it persists on the workflow.
  const workflowDefinition = { nodes: [{ id: 't1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }], edges: [], variables: [] }
  rowsByTable[TABLES.organizations] = [{ id: 'org-1', settings: {} }]
  rowsByTable[TABLES.projects] = [{ id: 'proj-XYZ', org_id: 'org-1' }]
  rowsByTable[TABLES.executions] = [
    {
      id: 'exec-orig-1',
      workflow_id: 'wf-ABC',
      project_id: 'proj-XYZ',
      trigger_data: { amount: 100 },
      status: 'completed',
      workflow_definition: workflowDefinition,
      workflow_version: 1,
    },
  ]
  rowsByTable[TABLES.workflows] = [{
    id: 'wf-ABC', project_id: 'proj-XYZ', is_active: true, is_valid: true, version: 1,
    definition: workflowDefinition,
  }]
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
}

describe('Replay Non-Duplicate (Idempotency) — real replayExecution()', () => {
  beforeEach(resetFixtures)

  it('generates a new execution ID distinct from the original', async () => {
    const newId = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    expect(newId).not.toBe('exec-orig-1')
    expect(newId).toMatch(/^exec-[0-9a-f-]{36}$/)
  })

  it('creates a new row in the executions table rather than mutating the original', async () => {
    const newId = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    const ids = rowsByTable[TABLES.executions].map(r => r.id)
    expect(ids).toContain('exec-orig-1')
    expect(ids).toContain(newId)
    expect(ids.length).toBe(2)
  })

  it('preserves workflow_id and project_id from the original execution', async () => {
    const newId = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    const created = rowsByTable[TABLES.executions].find(r => r.id === newId)!
    expect(created.workflow_id).toBe('wf-ABC')
    expect(created.project_id).toBe('proj-XYZ')
  })

  it('marks the new execution as triggered_by "replay"', async () => {
    const newId = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    const created = rowsByTable[TABLES.executions].find(r => r.id === newId)!
    expect(created.triggered_by).toBe('replay')
  })

  it('copies trigger_data without sharing the original reference', async () => {
    const newId = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    const created = rowsByTable[TABLES.executions].find(r => r.id === newId)!
    expect(created.trigger_data).toEqual({ amount: 100 })

    const original = rowsByTable[TABLES.executions].find(r => r.id === 'exec-orig-1')!
    ;(created.trigger_data as Record<string, unknown>).amount = 999
    expect((original.trigger_data as Record<string, unknown>).amount).toBe(100)
  })

  it('two consecutive replays of the same execution get different IDs', async () => {
    const id1 = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    const id2 = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    expect(id1).not.toBe(id2)
  })

  it('replays the original persisted workflow snapshot and version, not the latest workflow definition', async () => {
    const originalSnapshot = {
      nodes: [{ id: 'snapshot-trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { marker: 'original' } }],
      edges: [],
      variables: [],
    }
    rowsByTable[TABLES.executions][0].workflow_definition = originalSnapshot
    rowsByTable[TABLES.executions][0].workflow_version = 4
    rowsByTable[TABLES.workflows][0].version = 9
    rowsByTable[TABLES.workflows][0].definition = {
      nodes: [{ id: 'latest-trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { marker: 'latest' } }],
      edges: [],
      variables: [],
    }

    const replayId = await replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: true })
    const replay = rowsByTable[TABLES.executions].find(row => row.id === replayId)!

    expect(replay.workflow_definition).toEqual(originalSnapshot)
    expect(replay.workflow_version).toBe(4)
  })

  it('throws when replaying an execution that does not exist', async () => {
    await expect(replayExecution('exec-does-not-exist', 'user-1', { confirmSideEffects: true })).rejects.toThrow('Execution not found')
  })

  it('refuses to replay without explicit side-effect confirmation and creates nothing', async () => {
    // @ts-expect-error the options argument is required by the service contract
    await expect(replayExecution('exec-orig-1', 'user-1')).rejects.toThrow('Explicit confirmation is required')
    await expect(replayExecution('exec-orig-1', 'user-1', { confirmSideEffects: false })).rejects.toThrow('Explicit confirmation is required')
    expect(rowsByTable[TABLES.executions]).toHaveLength(1)
  })

  it('startExecution itself always generates a fresh, unique ID', async () => {
    const id1 = await startExecution({
      workflowId: 'wf-ABC',
      projectId: 'proj-XYZ',
      userId: 'user-1',
      triggeredBy: 'manual',
      triggerData: {},
      background: false, // skip enqueue for this direct test
    })
    const id2 = await startExecution({
      workflowId: 'wf-ABC',
      projectId: 'proj-XYZ',
      userId: 'user-1',
      triggeredBy: 'manual',
      triggerData: {},
      background: false,
    })
    expect(id1).not.toBe(id2)
  })
})
