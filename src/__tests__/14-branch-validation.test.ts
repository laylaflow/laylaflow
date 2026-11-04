import { describe, expect, it } from 'bun:test'
import { validateWorkflowDAG } from '@/services/dag-validator'

const base = { position: { x: 0, y: 0 }, data: {} }

describe('workflow branch validation', () => {
  it('rejects condition edges without explicit branch handles', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'c', type: 'condition', ...base },
        { id: 'x', type: 'transform', ...base },
      ],
      edges: [{ id: 'e', source: 'c', target: 'x' }],
      variables: [],
    })
    expect(result.isValid).toBe(false)
    expect(result.errors.join(' ')).toContain('sourceHandle=true or false')
  })

  it('accepts explicit true/false condition edges', () => {
    const result = validateWorkflowDAG({
      nodes: [
        { id: 'g', type: 'trigger', ...base },
        { id: 'c', type: 'condition', ...base, data: { condition: 'true' } },
        { id: 't', type: 'transform', ...base },
        { id: 'f', type: 'transform', ...base },
      ],
      edges: [
        { id: 'e0', source: 'g', target: 'c' },
        { id: 'et', source: 'c', target: 't', sourceHandle: 'true' },
        { id: 'ef', source: 'c', target: 'f', sourceHandle: 'false' },
      ],
      variables: [],
    })
    expect(result.isValid).toBe(true)
  })
})
