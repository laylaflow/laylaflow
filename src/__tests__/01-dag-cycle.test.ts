/**
 * §17 Test 1: DAG Cycle Detection
 * Validates that the three-color DFS correctly detects cycles
 * in workflow definitions of various shapes.
 */
import { describe, it, expect } from 'bun:test'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

function makeDefinition(nodes: WorkflowDefinition['nodes'], edges: WorkflowDefinition['edges']): WorkflowDefinition {
  return { nodes, edges, variables: [] }
}

function node(id: string, type: WorkflowDefinition['nodes'][0]['type'] = 'action'): WorkflowDefinition['nodes'][0] {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, ...(type === 'action' ? { url: 'https://example.com' } : {}) } }
}

function edge(id: string, source: string, target: string, sourceHandle?: string): WorkflowDefinition['edges'][0] {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

describe('DAG Validator — Cycle Detection', () => {
  it('accepts a valid linear workflow (trigger → action → action)', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a1', 'action'), node('a2', 'action')],
      [edge('e1', 't1', 'a1'), edge('e2', 'a1', 'a2')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('accepts a valid branching workflow', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a1'), node('a2'), node('m1', 'merge')],
      [edge('e1', 't1', 'a1'), edge('e2', 't1', 'a2'), edge('e3', 'a1', 'm1'), edge('e4', 'a2', 'm1')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(true)
  })

  it('detects a simple 2-node cycle: A → B → A', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a'), node('b')],
      [edge('e1', 't1', 'a'), edge('e2', 'a', 'b'), edge('e3', 'b', 'a')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Cycle detected'))).toBe(true)
  })

  it('detects a 3-node cycle: A → B → C → A', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a'), node('b'), node('c')],
      [edge('e1', 't1', 'a'), edge('e2', 'a', 'b'), edge('e3', 'b', 'c'), edge('e4', 'c', 'a')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Cycle detected'))).toBe(true)
  })

  it('detects a self-loop: A → A', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a')],
      [edge('e1', 't1', 'a'), edge('e2', 'a', 'a')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Cycle detected'))).toBe(true)
  })

  it('detects a cycle in a complex graph with branches', () => {
    // trigger → a → b → d → a (cycle, bypassing c)
    //          a → c → d
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a'), node('b'), node('c'), node('d')],
      [
        edge('e1', 't1', 'a'),
        edge('e2', 'a', 'b'),
        edge('e3', 'a', 'c'),
        edge('e4', 'b', 'd'),
        edge('e5', 'c', 'd'),
        edge('e6', 'd', 'a'), // cycle back
      ],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Cycle detected'))).toBe(true)
  })

  it('rejects duplicate node IDs', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a1'), node('a1', 'action')],
      [edge('e1', 't1', 'a1')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('Duplicate node ID'))).toBe(true)
  })

  it('rejects edges referencing non-existent nodes', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a1')],
      [edge('e1', 't1', 'a1'), edge('e2', 'a1', 'ghost')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('non-existent'))).toBe(true)
  })

  it('rejects trigger nodes with incoming edges', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a1')],
      [edge('e1', 'a1', 't1'), edge('e2', 't1', 'a1')],
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('must not have incoming edges'))).toBe(true)
  })

  it('rejects unreachable non-trigger nodes', () => {
    const def = makeDefinition(
      [node('t1', 'trigger'), node('a1'), node('a2')],
      [edge('e1', 't1', 'a1')], // a2 has no incoming edge
    )
    const result = validateWorkflowDAG(def)
    expect(result.isValid).toBe(false)
    expect(result.errors.some(e => e.includes('unreachable'))).toBe(true)
  })

  it('rejects empty workflow', () => {
    const result = validateWorkflowDAG(makeDefinition([], []))
    expect(result.isValid).toBe(false)
    expect(result.errors[0]).toContain('at least one node')
  })
})
