/**
 * Error-workflow sweep — the settings parser (pure) and the dispatch flow
 * against an in-memory Supabase stand-in: dispatch on failure, org-scoping,
 * inactive/invalid skips, self-reference skip, and the context marker.
 */

import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { parseFailureSettings, sweepDispatchErrorWorkflows } from '@/services/error-workflow-sweep'

type Row = Record<string, any>
const originalFrom = (supabaseAdmin as any).from

afterEach(() => { ;(supabaseAdmin as any).from = originalFrom })
afterAll(() => { ;(supabaseAdmin as any).from = originalFrom })

describe('parseFailureSettings', () => {
  it('reads the error workflow id and the Slack opt-out', () => {
    expect(parseFailureSettings({ onFailure: { errorWorkflowId: 'wf-1', notifySlack: false } }))
      .toEqual({ errorWorkflowId: 'wf-1', notifySlackDisabled: true, notifyEmailDisabled: false, emailTo: [] })
  })

  it('defaults to alerting enabled', () => {
    expect(parseFailureSettings({ onFailure: { errorWorkflowId: 'wf-1' } }))
      .toEqual({ errorWorkflowId: 'wf-1', notifySlackDisabled: false, notifyEmailDisabled: false, emailTo: [] })
  })

  it('treats absent, malformed and empty settings as unconfigured', () => {
    expect(parseFailureSettings(undefined)).toEqual({ emailTo: [] })
    expect(parseFailureSettings(null)).toEqual({ emailTo: [] })
    expect(parseFailureSettings('nope')).toEqual({ emailTo: [] })
    expect(parseFailureSettings([])).toEqual({ emailTo: [] })
    expect(parseFailureSettings({ onFailure: null })).toEqual({ emailTo: [] })
    expect(parseFailureSettings({ onFailure: 'nope' })).toEqual({ emailTo: [] })
    expect(parseFailureSettings({})).toEqual({ emailTo: [] })
  })

  it('ignores blank error workflow references but keeps the rest', () => {
    expect(parseFailureSettings({ onFailure: { errorWorkflowId: '   ' } }))
      .toEqual({ notifySlackDisabled: false, notifyEmailDisabled: false, emailTo: [] })
  })

  it('reads the chosen failure email recipients: trimmed, lower case, no repeats, at most five', () => {
    expect(parseFailureSettings({ onFailure: { emailTo: [' Ada@Example.com ', 'ada@example.com', 'b@x.co', 7, '', 'c@x.co', 'd@x.co', 'e@x.co', 'f@x.co'] } }).emailTo)
      .toEqual(['ada@example.com', 'b@x.co', 'c@x.co', 'd@x.co', 'e@x.co'])
    expect(parseFailureSettings({ onFailure: { notifyEmail: false } }).notifyEmailDisabled).toBe(true)
  })
})

// In-memory stand-in covering the queries the sweep makes.
function makeDb(tables: Record<string, Row[]>, opts?: { onExecUpdate?: (id: string, patch: Row) => void; startedExecutions?: Row[] }) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let notIn: { field: string; values: string[] } | null = null
    let countMode = false
    let head = false
    let patch: Row | null = null
    let selected: string[] | null = null
    const run = () => {
      let hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      if (notIn) hit = hit.filter(r => !notIn!.values.includes(String(r[notIn!.field])))
      if (patch) {
        for (const r of hit) Object.assign(r, patch)
        if (table === 'executions' && opts?.onExecUpdate) for (const r of hit) opts.onExecUpdate(String(r.id), patch)
        return { data: selected ? hit.map(r => Object.fromEntries(selected!.map(c => [c, r[c]]))) : null, error: null }
      }
      return { data: head ? null : (selected ? hit.map(r => Object.fromEntries(selected!.map(c => [c, r[c]]))) : hit), error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) {
        if (_c && _c !== '*') selected = _c.split(',').map(c => c.trim().split('(')[0])
        if (o?.count) countMode = true
        if (o?.head) head = true
        return b
      },
      eq(f: string, v: unknown) { filters.push(r => String(r[f]) === String(v)); return b },
      in(f: string, v: unknown[]) { filters.push(r => v.includes(r[f])); return b },
      not(f: string, _op: string, v: string) {
        // not('triggered_by', 'in', '(a,b)') — parse the parenthesised list.
        const values = String(v).replace(/[()]/g, '').split(',').map(s => s.trim()).filter(Boolean)
        notIn = { field: f, values }
        return b
      },
      gte(f: string, v: string) { filters.push(r => String(r[f] ?? '') >= v); return b },
      order(_f?: string, _o?: unknown) { return b },
      limit(_n?: number) { return b },
      update(p: Row) { patch = p; return b },
      insert(row: Row) {
        const rows = Array.isArray(row) ? row : [row]
        for (const r of rows) (tables[table] ??= []).push(r)
        if (table === 'executions' && opts?.startedExecutions) opts.startedExecutions.push(...rows)
        return b
      },
      upsert(row: Row) { return b.insert(row) },
      maybeSingle() { const r = run(); const data = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data; return Promise.resolve({ ...r, data }) },
      single() { return b.maybeSingle() },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

const baseExecution = (overrides: Row = {}): Row => ({
  id: 'exec-1', workflow_id: 'wf-a', project_id: 'p1', status: 'failed', triggered_by: 'webhook',
  error: null, finished_at: new Date().toISOString(), context: null, trigger_data: null, ...overrides,
})

describe('sweepDispatchErrorWorkflows', () => {
  it('dispatches the configured error workflow with the failure context and marks the execution', async () => {
    const execUpdates: Array<{ id: string; patch: Row }> = []
    ;(supabaseAdmin as any).from = makeDb({
      executions: [baseExecution()],
      workflows: [
        { id: 'wf-a', name: 'Nightly sync', project_id: 'p1', settings: { onFailure: { errorWorkflowId: 'wf-b' } } },
        { id: 'wf-b', name: 'Failure handler', project_id: 'p2', is_valid: true, is_active: true },
      ],
      projects: [
        { id: 'p1', org_id: 'o1' },
        { id: 'p2', org_id: 'o1' },
      ],
      node_executions: [{ node_id: 'n1', node_type: 'http_request', status: 'failed', error: null, created_at: new Date().toISOString() }],
    }, {
      onExecUpdate: (id, patch) => execUpdates.push({ id, patch }),
    })
    // Capture the dispatch contract the sweep passes to the engine.
    let captured: Record<string, any> | null = null
    const dispatched = await sweepDispatchErrorWorkflows({
      startExecution: async (params: any) => {
        captured = params
        return 'exec-err-1'
      },
    })
    expect(dispatched).toBe(1)
    expect(captured!.triggerIdempotencyKey).toBe('errorwf:exec-1')
    expect(captured!.triggeredBy).toBe('error_handler')
    expect(captured!.workflowId).toBe('wf-b')
    expect(captured!.triggerData.failedExecutionId).toBe('exec-1')
    expect(captured!.triggerData.failedWorkflowName).toBe('Nightly sync')
    expect(Array.isArray(captured!.triggerData.failedNodes)).toBe(true)
    // The engine insert itself is exercised by the engine's own suites; here
    // the injected dispatcher proves the sweep reached it and marked context.
    expect(execUpdates[0].patch.context.error_workflow_dispatched).toBe(true)
    expect(execUpdates[0].patch.context.error_workflow_execution_id).toBe('exec-err-1')
  })

  it('never dispatches when no error workflow is configured', async () => {
    let startCalled = false
    ;(supabaseAdmin as any).from = makeDb({
      executions: [baseExecution()],
      workflows: [{ id: 'wf-a', name: 'Plain', project_id: 'p1', settings: {} }],
      projects: [{ id: 'p1', org_id: 'o1' }],
    })
    const dispatched = await sweepDispatchErrorWorkflows({ startExecution: async () => { startCalled = true; return 'x' } })
    expect(dispatched).toBe(0)
    expect(startCalled).toBe(false)
  })

  it('skips error workflows in another organization', async () => {
    let startCalled = false
    ;(supabaseAdmin as any).from = makeDb({
      executions: [baseExecution()],
      workflows: [
        { id: 'wf-a', name: 'A', project_id: 'p1', settings: { onFailure: { errorWorkflowId: 'wf-b' } } },
        { id: 'wf-b', name: 'B', project_id: 'p9', is_valid: true, is_active: true },
      ],
      projects: [{ id: 'p1', org_id: 'o1' }, { id: 'p9', org_id: 'o2' }],
    })
    const dispatched = await sweepDispatchErrorWorkflows({ startExecution: async () => { startCalled = true; return 'x' } })
    expect(dispatched).toBe(0)
    expect(startCalled).toBe(false)
  })

  it('skips inactive or invalid error workflows', async () => {
    for (const flags of [{ is_valid: true, is_active: false }, { is_valid: false, is_active: true }]) {
      let startCalled = false
      ;(supabaseAdmin as any).from = makeDb({
        executions: [baseExecution()],
        workflows: [
          { id: 'wf-a', name: 'A', project_id: 'p1', settings: { onFailure: { errorWorkflowId: 'wf-b' } } },
          { id: 'wf-b', name: 'B', project_id: 'p2', ...flags },
        ],
        projects: [{ id: 'p1', org_id: 'o1' }, { id: 'p2', org_id: 'o1' }],
      })
      const dispatched = await sweepDispatchErrorWorkflows({ startExecution: async () => { startCalled = true; return 'x' } })
      expect(dispatched).toBe(0)
      expect(startCalled).toBe(false)
    }
  })

  it('skips a workflow configured as its own error workflow', async () => {
    let startCalled = false
    ;(supabaseAdmin as any).from = makeDb({
      executions: [baseExecution()],
      workflows: [{ id: 'wf-a', name: 'A', project_id: 'p1', settings: { onFailure: { errorWorkflowId: 'wf-a' } } }],
      projects: [{ id: 'p1', org_id: 'o1' }],
    })
    const dispatched = await sweepDispatchErrorWorkflows({ startExecution: async () => { startCalled = true; return 'x' } })
    expect(dispatched).toBe(0)
    expect(startCalled).toBe(false)
  })

  it('does not re-dispatch an execution already marked', async () => {
    ;(supabaseAdmin as any).from = makeDb({
      executions: [baseExecution({ context: { error_workflow_dispatched: true } })],
      workflows: [{ id: 'wf-a', name: 'A', project_id: 'p1', settings: { onFailure: { errorWorkflowId: 'wf-b' } } }],
      projects: [{ id: 'p1', org_id: 'o1' }],
    })
    expect(await sweepDispatchErrorWorkflows()).toBe(0)
  })
})
