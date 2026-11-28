/**
 * Workflow diff — visual PR review logic.
 *
 * Confirms computeWorkflowDiff correctly classifies nodes and edges as
 * added, removed, moved, modified, or unchanged, and that the summary
 * counts are accurate. The overlay component (review-overlay.tsx) is
 * integration-level and exercised by E2E; this file locks in the pure
 * logic so a refactor can't silently change the semantics.
 */
import { describe, it, expect } from 'bun:test'
import { computeWorkflowDiff, hasReviewableChanges } from '@/lib/workflow-diff'
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

function node(id: string, type: WorkflowNode['type'], position: { x: number; y: number } = { x: 0, y: 0 }, data: Record<string, unknown> = { label: id }): WorkflowNode {
  return { id, type, position, data }
}

function edge(id: string, source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

function def(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowDefinition {
  return { nodes, edges, variables: [] }
}

describe('computeWorkflowDiff', () => {
  it('returns all-unchanged for identical definitions', () => {
    const d = def([node('a', 'manual_trigger')], [])
    const diff = computeWorkflowDiff(d, d)
    expect(diff.summary.added).toBe(0)
    expect(diff.summary.removed).toBe(0)
    expect(diff.summary.moved).toBe(0)
    expect(diff.summary.modified).toBe(0)
    expect(diff.summary.unchanged).toBe(1)
    expect(hasReviewableChanges(diff)).toBe(false)
  })

  it('classifies a node only in head as added', () => {
    const base = def([node('a', 'manual_trigger')], [])
    const head = def([node('a', 'manual_trigger'), node('b', 'http_request')], [])
    const diff = computeWorkflowDiff(base, head)
    expect(diff.nodes['b'].change).toBe('added')
    expect(diff.summary.added).toBe(1)
    expect(hasReviewableChanges(diff)).toBe(true)
  })

  it('classifies a node only in base as removed', () => {
    const base = def([node('a', 'manual_trigger'), node('b', 'http_request')], [])
    const head = def([node('a', 'manual_trigger')], [])
    const diff = computeWorkflowDiff(base, head)
    expect(diff.nodes['b'].change).toBe('removed')
    expect(diff.nodes['b'].basePosition).toEqual({ x: 0, y: 0 })
    expect(diff.summary.removed).toBe(1)
  })

  it('classifies a node with a changed position as moved', () => {
    const base = def([node('a', 'manual_trigger', { x: 0, y: 0 })], [])
    const head = def([node('a', 'manual_trigger', { x: 100, y: 50 })], [])
    const diff = computeWorkflowDiff(base, head)
    expect(diff.nodes['a'].change).toBe('moved')
    expect(diff.nodes['a'].basePosition).toEqual({ x: 0, y: 0 })
    expect(diff.nodes['a'].headPosition).toEqual({ x: 100, y: 50 })
    expect(diff.summary.moved).toBe(1)
  })

  it('classifies a node with changed data (but same position) as modified', () => {
    const base = def([node('a', 'http_request', { x: 0, y: 0 }, { label: 'A', url: 'https://old.example' })], [])
    const head = def([node('a', 'http_request', { x: 0, y: 0 }, { label: 'A', url: 'https://new.example' })], [])
    const diff = computeWorkflowDiff(base, head)
    expect(diff.nodes['a'].change).toBe('modified')
    expect(diff.nodes['a'].changedKeys).toContain('url')
    expect(diff.nodes['a'].changedKeys).not.toContain('label')
    expect(diff.summary.modified).toBe(1)
  })

  it('classifies a node with both moved AND modified data as modified (more meaningful)', () => {
    const base = def([node('a', 'http_request', { x: 0, y: 0 }, { url: 'https://old.example' })], [])
    const head = def([node('a', 'http_request', { x: 100, y: 50 }, { url: 'https://new.example' })], [])
    const diff = computeWorkflowDiff(base, head)
    expect(diff.nodes['a'].change).toBe('modified')
    expect(diff.nodes['a'].changedKeys).toContain('url')
    expect(diff.summary.modified).toBe(1)
  })

  it('detects added and removed edges', () => {
    const base = def(
      [node('a', 'manual_trigger'), node('b', 'http_request'), node('c', 'slack_message')],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'c')],
    )
    const head = def(
      [node('a', 'manual_trigger'), node('b', 'http_request'), node('c', 'slack_message')],
      [edge('e1', 'a', 'b'), edge('e3', 'a', 'c')], // e2 removed, e3 added
    )
    const diff = computeWorkflowDiff(base, head)
    expect(diff.edges['e2'].change).toBe('removed')
    expect(diff.edges['e3'].change).toBe('added')
    expect(diff.summary.edgesAdded).toBe(1)
    expect(diff.summary.edgesRemoved).toBe(1)
  })

  it('detects modified edges (target change)', () => {
    const base = def(
      [node('a', 'manual_trigger'), node('b', 'http_request'), node('c', 'slack_message')],
      [edge('e1', 'a', 'b')],
    )
    const head = def(
      [node('a', 'manual_trigger'), node('b', 'http_request'), node('c', 'slack_message')],
      [edge('e1', 'a', 'c')], // same id, different target
    )
    const diff = computeWorkflowDiff(base, head)
    expect(diff.edges['e1'].change).toBe('modified')
    expect(diff.edges['e1'].changedFields).toContain('target')
    expect(diff.summary.edgesModified).toBe(1)
  })

  it('hasReviewableChanges is false for a no-op diff', () => {
    const d = def([node('a', 'manual_trigger')], [])
    expect(hasReviewableChanges(computeWorkflowDiff(d, d))).toBe(false)
  })

  it('summary counts add up correctly for a mixed diff', () => {
    const base = def(
      [
        node('a', 'manual_trigger'),
        node('b', 'http_request', { x: 0, y: 0 }, { url: 'https://old.example' }),
        node('c', 'slack_message', { x: 200, y: 0 }),
        node('d', 'gmail_send', { x: 400, y: 0 }), // to be removed
      ],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'c')],
    )
    const head = def(
      [
        node('a', 'manual_trigger'),
        node('b', 'http_request', { x: 0, y: 0 }, { url: 'https://new.example' }), // modified
        node('c', 'slack_message', { x: 250, y: 0 }), // moved
        node('e', 'human_approval', { x: 400, y: 0 }), // added (replaces d)
      ],
      [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'e')], // e3 added
    )
    const diff = computeWorkflowDiff(base, head)
    expect(diff.summary).toEqual({
      added: 1,        // e
      removed: 1,      // d
      moved: 1,        // c
      modified: 1,     // b
      unchanged: 1,    // a
      edgesAdded: 1,   // e3
      edgesRemoved: 0, // e2 still exists in both, target/source unchanged
      edgesModified: 0,
    })
    expect(hasReviewableChanges(diff)).toBe(true)
  })
})
