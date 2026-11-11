/**
 * Auto-fix for typed-edge mismatches. The fix must be functional at run time:
 * the inserted Formula node reads the source through the execution context
 * (keyed by node id) and the target's own expression reads the Formula node.
 */
import { describe, it, expect } from 'bun:test'
import { proposeAutoFix, applyAutoFix, nodeOutputRef, knownAutoFixTargets } from '@/lib/auto-fix'
import { computeEdgeTypeVerdicts, findTypeMismatches } from '@/lib/typed-ports'
import { safeEval } from '@/services/safe-evaluator'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

function node(id: string, type: WorkflowNode['type'], x: number, data: Record<string, unknown> = { label: id }): WorkflowNode {
  return { id, type, position: { x, y: 0 }, data }
}
function def(nodes: WorkflowNode[], edges: Array<[string, string, string]>): WorkflowDefinition {
  return { nodes, edges: edges.map(([id, source, target]) => ({ id, source, target })), variables: [] }
}

describe('proposeAutoFix', () => {
  const definition = def(
    [node('http-1', 'http_request', 0), node('iter-1', 'iterator', 400, { label: 'Loop', items: '' })],
    [['e1', 'http-1', 'iter-1']],
  )
  const verdict = () => findTypeMismatches(definition)[0]

  it('only proposes fixes for nodes that read a list from an expression', () => {
    expect(knownAutoFixTargets().sort()).toEqual(['aggregator', 'iterator'])
  })

  it('wraps the source in a list and points an empty target expression at it', () => {
    const proposal = proposeAutoFix(verdict(), definition)!
    expect(proposal.kind).toBe('wrap_in_list')
    expect(proposal.node.type).toBe('formula')
    expect(proposal.node.data.expression).toBe(`[${nodeOutputRef('http-1')}]`)
    expect(proposal.targetPatch).toEqual({ nodeId: 'iter-1', data: { items: `${nodeOutputRef(proposal.node.id)}.result` } })
    expect(proposal.node.position).toEqual({ x: 200, y: 0 })
  })

  it('produces a workflow that evaluates to a list at run time and clears the mismatch', () => {
    const proposal = proposeAutoFix(verdict(), definition)!
    const next = applyAutoFix(definition, proposal)
    expect(next.edges.map(e => `${e.source}>${e.target}`).sort()).toEqual([`${proposal.node.id}>iter-1`, `http-1>${proposal.node.id}`].sort())
    const response = { status: 200, data: { ok: true } }
    const formula = next.nodes.find(n => n.id === proposal.node.id)!
    const result = safeEval(String(formula.data.expression), { 'http-1': response })
    expect(result).toEqual([response])
    const iterator = next.nodes.find(n => n.id === 'iter-1')!
    const items = safeEval(String(iterator.data.items), { [proposal.node.id]: { result } })
    expect(Array.isArray(items)).toBe(true)
    expect((items as unknown[]).length).toBe(1)
    expect(findTypeMismatches(next)).toHaveLength(0)
  })

  it('never overwrites an expression the user already wrote', () => {
    const configured = def(
      [node('http-1', 'http_request', 0), node('agg-1', 'aggregator', 400, { label: 'Agg', source: '$["http-1"].items' })],
      [['e1', 'http-1', 'agg-1']],
    )
    const proposal = proposeAutoFix(findTypeMismatches(configured)[0], configured)!
    expect(proposal.targetPatch).toBeUndefined()
    expect(applyAutoFix(configured, proposal).nodes.find(n => n.id === 'agg-1')!.data.source).toBe('$["http-1"].items')
    expect(proposal.description).toContain('left unchanged')
  })

  it('does not mutate the input definition', () => {
    const before = JSON.stringify(definition)
    applyAutoFix(definition, proposeAutoFix(verdict(), definition)!)
    expect(JSON.stringify(definition)).toBe(before)
  })

  it('returns null for non-mismatch verdicts and unsupported targets', () => {
    expect(proposeAutoFix({ edgeId: 'e1', verdict: 'compatible', sourceType: 'object', targetType: 'array', reason: '' }, definition)).toBeNull()
    expect(proposeAutoFix({ edgeId: 'missing', verdict: 'mismatch', sourceType: 'object', targetType: 'array', reason: '' }, definition)).toBeNull()
    expect(proposeAutoFix({ edgeId: 'e1', verdict: 'mismatch', sourceType: 'object', targetType: 'string', reason: '' }, definition)).toBeNull()
  })
})

describe('registry no longer flags shapes the runtime accepts', () => {
  it('Merge and Knowledge Base Query accept any upstream output', () => {
    for (const source of ['webhook_trigger', 'http_request', 'ai_agent', 'gmail_send']) {
      for (const target of ['merge', 'rag_query']) {
        const d = def([node('a', source as WorkflowNode['type'], 0), node('b', target as WorkflowNode['type'], 300)], [['e', 'a', 'b']])
        expect(computeEdgeTypeVerdicts(d)[0].verdict).not.toBe('mismatch')
      }
    }
  })
})
