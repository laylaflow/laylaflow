/**
 * Execution breakpoints — contract + unit tests.
 *
 * Tests the breakpoint service (pure functions) and the API route
 * that lets users toggle breakpoints on nodes.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasBreakpoint, toggleBreakpoint, getBreakpointNodeIds, stripBreakpoints, shouldPauseAtBreakpoint, DEBUG_RUN_MARKER } from '@/services/execution-breakpoints'
import type { WorkflowDefinition } from '@/lib/types'

const ROOT = process.cwd()
function readSource(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8') }

// ─── Service unit tests (pure functions) ───────────────────────────

describe('hasBreakpoint — pure function', () => {
  it('returns true when data.breakpoint is true', () => {
    expect(hasBreakpoint({ data: { breakpoint: true } })).toBe(true)
  })
  it('returns false when data.breakpoint is false', () => {
    expect(hasBreakpoint({ data: { breakpoint: false } })).toBe(false)
  })
  it('returns false when data.breakpoint is missing', () => {
    expect(hasBreakpoint({ data: {} })).toBe(false)
  })
  it('returns false when data is undefined', () => {
    expect(hasBreakpoint({ data: undefined as unknown as Record<string, unknown> })).toBe(false)
  })
})

describe('toggleBreakpoint — pure function', () => {
  it('adds breakpoint when not present', () => {
    const result = toggleBreakpoint({ foo: 'bar' })
    expect(result.breakpoint).toBe(true)
    expect(result.foo).toBe('bar')
  })
  it('removes breakpoint when present', () => {
    const result = toggleBreakpoint({ breakpoint: true, foo: 'bar' })
    expect(result.breakpoint).toBeUndefined()
    expect(result.foo).toBe('bar')
  })
  it('does not mutate the input', () => {
    const input = { foo: 'bar' }
    const result = toggleBreakpoint(input)
    expect(input).toEqual({ foo: 'bar' })
    expect(result).not.toBe(input)
  })
})

describe('getBreakpointNodeIds — pure function', () => {
  it('returns IDs of nodes with breakpoints', () => {
    const def: WorkflowDefinition = {
      nodes: [
        { id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { breakpoint: true } },
        { id: 'n2', type: 'set_variable', position: { x: 1, y: 0 }, data: {} },
        { id: 'n3', type: 'http_request', position: { x: 2, y: 0 }, data: { breakpoint: true } },
      ],
      edges: [],
      variables: [],
    }
    expect(getBreakpointNodeIds(def)).toEqual(['n1', 'n3'])
  })
  it('returns empty array when no breakpoints', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
      variables: [],
    }
    expect(getBreakpointNodeIds(def)).toEqual([])
  })
})

describe('stripBreakpoints — pure function', () => {
  it('removes all breakpoints from the definition', () => {
    const def: WorkflowDefinition = {
      nodes: [
        { id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { breakpoint: true, label: 'Start' } },
        { id: 'n2', type: 'http_request', position: { x: 1, y: 0 }, data: { breakpoint: true, url: 'https://example.com' } },
      ],
      edges: [],
      variables: [],
    }
    const stripped = stripBreakpoints(def)
    expect(stripped.nodes[0].data.breakpoint).toBeUndefined()
    expect(stripped.nodes[0].data.label).toBe('Start')
    expect(stripped.nodes[1].data.breakpoint).toBeUndefined()
    expect(stripped.nodes[1].data.url).toBe('https://example.com')
  })
  it('returns the same definition when no breakpoints', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
      variables: [],
    }
    expect(stripBreakpoints(def)).toBe(def)
  })
  it('does not mutate the input', () => {
    const def: WorkflowDefinition = {
      nodes: [{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { breakpoint: true } }],
      edges: [],
      variables: [],
    }
    stripBreakpoints(def)
    expect(def.nodes[0].data.breakpoint).toBe(true)
  })
})

describe('shouldPauseAtBreakpoint — pure function', () => {
  it('returns true when breakpoint is set AND debug mode is on', () => {
    expect(shouldPauseAtBreakpoint(
      { id: 'n1', data: { breakpoint: true } },
      { __laylaflow_debug: true },
    )).toBe(true)
  })
  it('returns false when breakpoint is set but debug mode is off (production)', () => {
    expect(shouldPauseAtBreakpoint(
      { id: 'n1', data: { breakpoint: true } },
      {},
    )).toBe(false)
  })
  it('returns false when no breakpoint', () => {
    expect(shouldPauseAtBreakpoint(
      { id: 'n1', data: {} },
      { __laylaflow_debug: true },
    )).toBe(false)
  })
})

// ─── Route contract ────────────────────────────────────────────────

describe('GET/POST/DELETE /api/v1/workflows/{id}/breakpoints — route contract', () => {
  const source = () => readSource('src/app/api/v1/workflows/[id]/breakpoints/route.ts')

  it('uses the shared handler wrapper and exports GET, POST, DELETE', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { GET, POST, DELETE } = handlers')
  })

  it('authorizes via verifyOrgAccess before any work', () => {
    expect(source()).toContain('verifyOrgAccess(TABLES.workflows, params.id, ctx.orgId)')
  })

  it('GET delegates to getBreakpointNodeIds', () => {
    expect(source()).toContain('getBreakpointNodeIds(definition)')
  })

  it('POST requires nodeId and toggles via toggleBreakpoint', () => {
    const src = source()
    expect(src).toContain("'nodeId is required and must be at most 100 characters'")
    expect(src).toContain('toggleBreakpoint(node.data)')
  })

  it('POST returns the active state and all breakpoints', () => {
    expect(source()).toContain('active: breakpointActive')
  })

  it('DELETE delegates to stripBreakpoints', () => {
    expect(source()).toContain('stripBreakpoints(definition)')
  })
})

// ─── Publish gate wiring ──────────────────────────────────────────

describe('Publish gate strips breakpoints', () => {
  it('the shared publish service imports stripBreakpoints and the update route wires the gate', () => {
    expect(readSource('src/services/workflow-publish.ts')).toContain("import { stripBreakpoints } from '@/services/execution-breakpoints'")
    expect(readSource('src/app/api/v1/workflows/[id]/route.ts')).toContain('definitionForPublishGate')
  })

  it('the definitionForPublishGate function calls stripBreakpoints', () => {
    expect(readSource('src/services/workflow-publish.ts')).toContain('stripBreakpoints({ ...def, variables: [] })')
  })
})

// ─── Engine wiring: the pause is real, not dead code ───────────────

describe('engine wiring — debug runs pause at breakpoints', () => {
  const engineSource = () => readSource('src/services/execution-engine.ts')
  const breakpointStart = engineSource().indexOf("rpc('pause_execution_for_breakpoint'")

  it('the engine calls the transactional breakpoint pause before the step starts', () => {
    const src = engineSource()
    expect(breakpointStart).toBeGreaterThan(-1)
    // The pause gates on the shared debug-marker decision, validates the lease
    // through the current-node update, and releases the worker when it parks.
    expect(src).toContain('shouldPauseAtBreakpoint(node, triggerData)')
    expect(src).toContain("rpc('pause_execution_for_breakpoint'")
    expect(src).toContain("p_worker_id: workerLeaseId || null")
    const pauseBlock = src.slice(breakpointStart, breakpointStart + 1200)
    expect(pauseBlock).toContain('clearExecutionCredentialCache(executionId)')
    expect(pauseBlock).toContain('return')
  })

  it('the pause happens before approvals and delays, so nothing has acted yet', () => {
    const src = engineSource()
    const pauseAt = src.indexOf("rpc('pause_execution_for_breakpoint'")
    const approvalAt = src.indexOf("if (node.type === 'human_approval' || node.type === 'manual_handoff') {")
    const delayAt = src.indexOf("if (node.type === 'delay') {")
    expect(pauseAt).toBeGreaterThan(-1)
    expect(approvalAt).toBeGreaterThan(pauseAt)
    expect(delayAt).toBeGreaterThan(pauseAt)
  })

  it('breakpoint nodes never join parallel waves', () => {
    expect(engineSource()).toContain('|| hasBreakpoint(candidate)')
  })
})

// ─── Debug marker plumbing ─────────────────────────────────────────

describe('debug run marker plumbing', () => {
  it('the marker is engine-owned and a caller can never supply it', () => {
    expect(DEBUG_RUN_MARKER).toBe('__laylaflow_debug')
    const route = readSource('src/app/api/v1/workflows/[id]/execute/route.ts')
    expect(route).toContain('[DEBUG_RUN_MARKER]: _ignoredDebug')
    expect(route).toContain('allowInactive ? { [DEBUG_RUN_MARKER]: true } : {}')
  })

  it('manual app runs are the only runs that carry the marker', () => {
    // allowInactive is true only for triggerType 'manual' without an API token.
    const route = readSource('src/app/api/v1/workflows/[id]/execute/route.ts')
    expect(route).toContain("const allowInactive = parsed.data.triggerType === 'manual' && !ctx.apiTokenId")
    expect(route).toContain('...(allowInactive ? { [DEBUG_RUN_MARKER]: true } : {})')
  })
})

// ─── Continue route ────────────────────────────────────────────────

describe('POST /api/v1/executions/{id}/continue — route contract', () => {
  const source = () => readSource('src/app/api/v1/executions/[id]/continue/route.ts')

  it('only releases runs that are actually parked at a breakpoint', () => {
    expect(source()).toContain("execution.status !== 'waiting' || execution.wait_kind !== 'breakpoint'")
  })

  it('releases through the transactional RPC and re-queues the same execution', () => {
    const src = source()
    expect(src).toContain("rpc('resume_execution_from_breakpoint'")
    expect(src).toContain("triggeredBy: 'breakpoint_resume'")
    expect(src).toContain('requeue(\'executions\', id')
  })

  it('keeps the debug marker flowing so later breakpoints still pause', () => {
    // The re-queued run carries the stored trigger data, marker included.
    expect(source()).toContain('decodeSensitiveField(\'executions\', \'trigger_data\', executionInfo.trigger_data)')
  })

  it('a queue failure never rolls back the durable release', () => {
    expect(source()).toContain('resumePendingRecovery: true')
  })
})

// ─── Migration contract ────────────────────────────────────────────

describe('breakpoint pause/release migration contract', () => {
  const migration = readSource('supabase/migrations/0231_breakpoint_pause_resume.sql')

  it('the pause parks transactionally and strips the released breakpoint from the snapshot', () => {
    expect(migration).toContain('pause_execution_for_breakpoint')
    expect(migration).toContain("wait_kind = 'breakpoint'")
    expect(migration).toContain("worker_lease_id = null, worker_heartbeat_at = null")
    expect(migration).toContain("(raw_node->'data') - 'breakpoint'")
    expect(migration).toContain('for update')
  })

  it('the release settles the pause row and reopens the run for the worker', () => {
    expect(migration).toContain('resume_execution_from_breakpoint')
    expect(migration).toContain("execution_row.wait_kind is distinct from 'breakpoint'")
    expect(migration).toContain("'BREAKPOINT_RESUMED'")
    expect(migration).toContain("set status = 'pending'")
    expect(migration).toContain('to service_role')
  })

  it('the disposable DB regression proves pause, lease refusal, strip and release', () => {
    const sqlTest = readSource('supabase/tests/0231_breakpoint_pause_resume.sql')
    expect(sqlTest).toContain('valid lease must park the debug run at the breakpoint')
    expect(sqlTest).toContain('the pause must strip the breakpoint from the run snapshot')
    expect(sqlTest).toContain('a mismatched lease must not park the debug run')
    expect(sqlTest).toContain('the settled pause row must record BREAKPOINT_RESUMED')
    expect(sqlTest).toContain('rollback;')
    expect(readSource('scripts/test-disposable-db.mjs')).toContain('supabase/tests/0231_breakpoint_pause_resume.sql')
  })

  it('the sweep workers never auto-resume a breakpoint wait', () => {
    // The delay sweep only touches wait_kind 'delay' (0112); the iterator
    // sweep only touches wait_kind 'iterator' (0223). No sweep knows the
    // breakpoint kind, so a parked debug run waits for a person.
    const delaySweep = readSource('supabase/migrations/0112_durable_delays.sql')
    expect(delaySweep).toContain("wait_kind = 'delay' and resume_at is not null")
    expect(migration).not.toContain('resume_due_delay_waits')
  })
})

// ─── OpenAPI ───────────────────────────────────────────────────────

describe('OpenAPI inventory — breakpoints route', () => {
  it('declares the new route', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/workflows/{id}/breakpoints']).toBeDefined()
    expect(spec.paths['/api/v1/workflows/{id}/breakpoints'].get).toBeDefined()
    expect(spec.paths['/api/v1/workflows/{id}/breakpoints'].post).toBeDefined()
    expect(spec.paths['/api/v1/workflows/{id}/breakpoints'].delete).toBeDefined()
  })
})
