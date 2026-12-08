import { describe, expect, it } from 'bun:test'
import { findMappingsToLaterSteps } from '@/lib/node-references'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, data: Record<string, unknown> = {}) => ({ id, type: 'set_variable', position: { x: 0, y: 0 }, data })
const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target })

describe('mappings that point at steps which run later', () => {
  const nodes = [node('a'), node('b', { value: '{{ a.name }}' }), node('c', { value: '{{ d.name }}' }), node('d')]
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'd')]

  it('flags a step that reads from a step further down the line', () => {
    expect(findMappingsToLaterSteps(nodes, edges)).toEqual([{ nodeId: 'c', sourceId: 'd' }])
  })

  it('accepts earlier steps, however far back, and ignores a step reading itself', () => {
    const ok = [node('a'), node('b'), node('c', { value: '{{ a.x }} {{ c.y }}' })]
    expect(findMappingsToLaterSteps(ok, [edge('a', 'b'), edge('b', 'c')])).toEqual([])
  })

  it('flags a step on a parallel branch, which never runs before this one', () => {
    const branched = [node('t'), node('left'), node('right', { v: '{{ left.out }}' })]
    expect(findMappingsToLaterSteps(branched, [edge('t', 'left'), edge('t', 'right')])).toEqual([{ nodeId: 'right', sourceId: 'left' }])
  })

  it('does not treat words that are not steps as references', () => {
    const plain = [node('a', { v: '{{ trigger.email }} {{ item.id }} {{ index }}' })]
    expect(findMappingsToLaterSteps(plain, [])).toEqual([])
  })

  it('surfaces as a plain warning on validation, never as an error that would stop an existing workflow', () => {
    const definition = {
      nodes: [
        { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'first', type: 'set_variable', position: { x: 0, y: 0 }, data: { label: 'Use later value', variableName: 'x', value: '{{ second.out }}' } },
        { id: 'second', type: 'set_variable', position: { x: 0, y: 0 }, data: { label: 'Make value', variableName: 'y', value: '1' } },
      ],
      edges: [edge('start', 'first'), edge('first', 'second')],
    } as unknown as WorkflowDefinition
    const result = validateWorkflowDAG(definition, { allowIncompleteConfig: true })
    expect(result.warnings.some(w => w.includes("'Use later value' uses data from 'Make value'"))).toBe(true)
    expect(result.errors.some(e => e.includes('uses data from'))).toBe(false)
  })
})
