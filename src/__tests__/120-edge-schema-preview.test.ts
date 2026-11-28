/**
 * Edge Schema Preview — pure derivation tests.
 *
 * Confirms deriveEdgeSchema returns the right field list for each
 * common node type, picks the right subset for multi-handle nodes
 * (condition, router), returns null for missing source nodes, and
 * that the field shape is consistent (name + type + sample).
 */
import { describe, it, expect } from 'bun:test'
import { deriveEdgeSchema, countKnownOutputShapes, knownOutputShapeTypes } from '@/lib/edge-schema'
import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

function node(id: string, type: WorkflowNode['type']): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id } }
}

function edge(id: string, source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

function def(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowDefinition {
  return { nodes, edges, variables: [] }
}

describe('deriveEdgeSchema', () => {
  it('returns null when the source node does not exist', () => {
    const d = def([node('a', 'manual_trigger')], [edge('e1', 'missing', 'a')])
    expect(deriveEdgeSchema({ source: 'missing' }, d)).toBeNull()
  })

  it('returns null for a node type with no known output shape', () => {
    // 'totally_made_up' isn't in NODE_OUTPUT_SHAPES.
    const fakeType = 'totally_made_up' as WorkflowNode['type']
    const d = def(
      [node('a', 'manual_trigger'), { id: 'x', type: fakeType, position: { x: 0, y: 0 }, data: {} }],
      [edge('e1', 'x', 'a')],
    )
    expect(deriveEdgeSchema({ source: 'x' }, d)).toBeNull()
  })

  it('derives the schema for webhook_trigger', () => {
    const d = def([node('w', 'webhook_trigger'), node('h', 'http_request')], [edge('e1', 'w', 'h')])
    const schema = deriveEdgeSchema({ source: 'w' }, d)
    expect(schema).not.toBeNull()
    expect(schema!.sourceNodeType).toBe('webhook_trigger')
    expect(schema!.fields.length).toBeGreaterThan(0)
    // Webhook event payload should include body and headers.
    const fieldNames = schema!.fields.map(f => f.name)
    expect(fieldNames).toContain('body')
    expect(fieldNames).toContain('headers')
  })

  it('derives the schema for http_request', () => {
    const d = def([node('h', 'http_request'), node('s', 'slack_message')], [edge('e1', 'h', 's')])
    const schema = deriveEdgeSchema({ source: 'h' }, d)
    expect(schema).not.toBeNull()
    const fieldNames = schema!.fields.map(f => f.name)
    expect(fieldNames).toContain('status')
    expect(fieldNames).toContain('data')
    expect(fieldNames).toContain('headers')
  })

  it('derives the schema for ai_agent', () => {
    const d = def([node('a', 'ai_agent'), node('h', 'human_approval')], [edge('e1', 'a', 'h')])
    const schema = deriveEdgeSchema({ source: 'a' }, d)
    expect(schema).not.toBeNull()
    const fieldNames = schema!.fields.map(f => f.name)
    expect(fieldNames).toContain('text')
    expect(fieldNames).toContain('usage')
  })

  it('derives the schema for rag_query', () => {
    const d = def([node('r', 'rag_query'), node('s', 'set_variable')], [edge('e1', 'r', 's')])
    const schema = deriveEdgeSchema({ source: 'r' }, d)
    expect(schema).not.toBeNull()
    const fieldNames = schema!.fields.map(f => f.name)
    expect(fieldNames).toContain('answer')
    expect(fieldNames).toContain('sources')
    expect(fieldNames).toContain('usage')
  })

  it('derives the schema for human_approval', () => {
    const d = def([node('h', 'human_approval'), node('s', 'slack_message')], [edge('e1', 'h', 's')])
    const schema = deriveEdgeSchema({ source: 'h' }, d)
    expect(schema).not.toBeNull()
    const fieldNames = schema!.fields.map(f => f.name)
    expect(fieldNames).toContain('status')
    expect(fieldNames).toContain('response')
  })

  it('uses the source handle to select the branch on condition nodes', () => {
    const d = def(
      [node('c', 'condition'), node('s', 'slack_message')],
      [edge('e1', 'c', 's', 'true')],
    )
    const schema = deriveEdgeSchema({ source: 'c', sourceHandle: 'true' }, d)
    expect(schema).not.toBeNull()
    expect(schema!.title).toContain('true branch')
  })

  it('uses the source handle to select the route on router nodes', () => {
    const d = def(
      [node('r', 'router'), node('s', 'slack_message')],
      [edge('e1', 'r', 's', 'primary')],
    )
    const schema = deriveEdgeSchema({ source: 'r', sourceHandle: 'primary' }, d)
    expect(schema).not.toBeNull()
    expect(schema!.title).toContain('primary route')
  })

  it('populates sourceNodeLabel from the node data.label', () => {
    const d: WorkflowDefinition = {
      nodes: [{ id: 'w', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: { label: 'Stripe webhook' } }],
      edges: [],
      variables: [],
    }
    const schema = deriveEdgeSchema({ source: 'w' }, d)
    expect(schema!.sourceNodeLabel).toBe('Stripe webhook')
  })

  it('falls back to the config label when node.data.label is missing', () => {
    const d: WorkflowDefinition = {
      nodes: [{ id: 'w', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
      variables: [],
    }
    const schema = deriveEdgeSchema({ source: 'w' }, d)
    expect(schema!.sourceNodeLabel).toBe('Webhook Trigger')
  })

  it('every field has a non-empty name and a valid type', () => {
    const d = def([node('h', 'http_request'), node('s', 'slack_message')], [edge('e1', 'h', 's')])
    const schema = deriveEdgeSchema({ source: 'h' }, d)!
    for (const f of schema.fields) {
      expect(f.name.length).toBeGreaterThan(0)
      expect(['string', 'number', 'boolean', 'object', 'array', 'any']).toContain(f.type)
    }
  })

  it('every field has a sample value (not undefined)', () => {
    const d = def([node('h', 'http_request'), node('s', 'slack_message')], [edge('e1', 'h', 's')])
    const schema = deriveEdgeSchema({ source: 'h' }, d)!
    for (const f of schema.fields) {
      expect(f.sample).not.toBeUndefined()
    }
  })

  it('exposes the typed-port source type as sourcePortType', () => {
    const d = def([node('w', 'webhook_trigger'), node('h', 'http_request')], [edge('e1', 'w', 'h')])
    const schema = deriveEdgeSchema({ source: 'w' }, d)!
    expect(schema.sourcePortType).toBe('event')
  })

  it('countKnownOutputShapes returns a positive number', () => {
    expect(countKnownOutputShapes()).toBeGreaterThan(10)
  })

  it('knownOutputShapeTypes lists the most common node types', () => {
    const types = knownOutputShapeTypes()
    expect(types).toContain('webhook_trigger')
    expect(types).toContain('manual_trigger')
    expect(types).toContain('http_request')
    expect(types).toContain('ai_agent')
    expect(types).toContain('openai_completion')
    expect(types).toContain('rag_query')
    expect(types).toContain('condition')
    expect(types).toContain('human_approval')
  })

  it('does not mutate the input definition', () => {
    const d = def([node('w', 'webhook_trigger'), node('h', 'http_request')], [edge('e1', 'w', 'h')])
    const original = JSON.stringify(d)
    deriveEdgeSchema({ source: 'w' }, d)
    expect(JSON.stringify(d)).toBe(original)
  })
})
