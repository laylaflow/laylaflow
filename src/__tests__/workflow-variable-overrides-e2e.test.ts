/**
 * End-to-end check for per-run variable overrides, through the real engine
 * entry points (startExecution, replayExecution) against the in-memory
 * Supabase fake. Covers: a run started with overrides stores them, the run
 * resolves them as its workflow variables, a replay of that run keeps them,
 * and a run without overrides uses the defaults.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { replayExecution, startExecution } from '@/services/execution-engine'
import { decodeSensitiveField } from '@/services/data-encryption'
import { resolveRunWorkflowVariables, VARIABLE_OVERRIDES_MARKER } from '@/lib/workflow-variable-overrides'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const rowsByTable: Record<string, FakeRow[]> = {}

const definition = {
  nodes: [{ id: 't1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
  edges: [],
  variables: [
    { id: 'v1', name: 'rate', type: 'number', defaultValue: 5 },
    { id: 'v2', name: 'label', type: 'string', defaultValue: 'standard' },
  ],
}

function reset() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  rowsByTable[TABLES.executions] = []
  rowsByTable[TABLES.projects] = [{ id: 'proj-XYZ', org_id: 'org-1' }]
  rowsByTable[TABLES.organizations] = [{ id: 'org-1', settings: { feature_flags: { execution_enabled: true } } }]
  rowsByTable[TABLES.workflows] = [{
    id: 'wf-ABC', project_id: 'proj-XYZ', is_active: true, is_valid: true, version: 1, definition,
  }]
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
}

function storedTriggerData(executionId: string): Record<string, unknown> {
  const row = rowsByTable[TABLES.executions].find(r => r.id === executionId)!
  return (decodeSensitiveField('executions', 'trigger_data', row.trigger_data) ?? {}) as Record<string, unknown>
}

async function start(overrides?: Record<string, unknown>) {
  return startExecution({
    workflowId: 'wf-ABC',
    projectId: 'proj-XYZ',
    userId: 'user-1',
    triggeredBy: 'manual',
    triggerData: { amount: 100 },
    workflowDefinition: definition as any,
    workflowVersion: 1,
    ...(overrides ? { variableOverrides: overrides } : {}),
  })
}

describe('per-run variable overrides, end to end', () => {
  beforeEach(reset)

  it('a run started with overrides stores them and resolves them as its workflow variables', async () => {
    const id = await start({ rate: 9 })
    const stored = storedTriggerData(id)
    expect(stored[VARIABLE_OVERRIDES_MARKER]).toEqual({ rate: 9 })

    const resolved = resolveRunWorkflowVariables(definition.variables, stored)
    expect(resolved.workflow).toEqual({ rate: 9, label: 'standard' })
    expect(resolved.visibleTriggerData).toEqual({ amount: 100 })
    expect(VARIABLE_OVERRIDES_MARKER in resolved.visibleTriggerData).toBe(false)
  })

  it('a run started without overrides uses the defaults and stores no marker', async () => {
    const id = await start()
    const stored = storedTriggerData(id)
    expect(VARIABLE_OVERRIDES_MARKER in stored).toBe(false)
    expect(resolveRunWorkflowVariables(definition.variables, stored).workflow).toEqual({ rate: 5, label: 'standard' })
  })

  it('a replay of an overridden run keeps the same overrides', async () => {
    const original = await start({ rate: 9, label: 'vip' })
    // A replay needs a finished source run, as in production.
    rowsByTable[TABLES.executions].find(r => r.id === original)!.status = 'completed'
    const replayId = await replayExecution(original, 'user-1', { confirmSideEffects: true })
    const replayed = storedTriggerData(replayId)
    expect(replayed[VARIABLE_OVERRIDES_MARKER]).toEqual({ rate: 9, label: 'vip' })
    expect(resolveRunWorkflowVariables(definition.variables, replayed).workflow).toEqual({ rate: 9, label: 'vip' })
  })

  it('overrides are never stored under the workflow variable names as plain trigger data', async () => {
    const id = await start({ rate: 9 })
    const stored = storedTriggerData(id)
    expect(stored.rate).toBeUndefined()
    expect(stored.workflow).toBeUndefined()
  })
})
