/**
 * Execution breakpoints — contract + unit tests.
 *
 * Tests the breakpoint service (pure functions) and the API route
 * that lets users toggle breakpoints on nodes.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasBreakpoint, toggleBreakpoint, getBreakpointNodeIds, stripBreakpoints, shouldPauseAtBreakpoint } from '@/services/execution-breakpoints'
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
