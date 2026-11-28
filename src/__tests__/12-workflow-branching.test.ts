import { describe, expect, it } from 'bun:test'
import { validateWorkflowDAG } from '@/services/dag-validator'

describe('workflow branch contracts', () => {
  it('accepts a condition with explicit true/false edge handles', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'g', type: 'trigger', position: { x: -1, y: 0 }, data: {} },
        { id: 'c', type: 'condition', position: { x: 0, y: 0 }, data: { condition: 'true' } },
        { id: 't', type: 'action', position: { x: 1, y: 0 }, data: { url: 'https://example.com' } },
        { id: 'f', type: 'action', position: { x: 1, y: 1 }, data: { url: 'https://example.com' } },
      ],
      edges: [
        { id: 'e0', source: 'g', target: 'c' },
        { id: 'e1', source: 'c', target: 't', sourceHandle: 'true' },
        { id: 'e2', source: 'c', target: 'f', sourceHandle: 'false' },
      ],
      variables: [],
    })
    expect(result.isValid).toBe(true)
  })
})
