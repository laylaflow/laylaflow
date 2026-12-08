import { describe, it, expect } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { addTemplateToCanvas, replaceWithTemplate } from '@/lib/template-insert'
import { findLoopBackEdges } from '@/lib/auto-layout'
import { isSubNodeType } from '@/lib/sub-nodes'
import { estimatedCardSize, stepAnchor } from '@/lib/card-design'
import { exposesErrorPort } from '@/lib/error-edge'
import type { WorkflowDefinition } from '@/lib/types'

// Every built-in template opens laid out by Tidy: no two steps overlap, and every plain step-after-step connection
// is a straight horizontal line. Cards differ in height, so straight means the port rows (top + anchor) line up.

function problems(d: WorkflowDefinition) {
  const steps = d.nodes.filter(node => !isSubNodeType(node.type))
  const box = (id: string) => {
    const node = d.nodes.find(item => item.id === id)!
    const data = node.data as Record<string, unknown>
    const size = estimatedCardSize({ type: node.type, data }, exposesErrorPort(node.type, data))
    return { ...node.position, ...size, port: node.position.y + stepAnchor(node.type, data, exposesErrorPort(node.type, data)) }
  }
  const issues: string[] = []
  for (let i = 0; i < steps.length; i++) for (let j = i + 1; j < steps.length; j++) {
    const a = box(steps[i].id), b = box(steps[j].id)
    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) issues.push(`overlap ${steps[i].id}/${steps[j].id}`)
  }
  const flow = d.edges.filter(edge => steps.some(s => s.id === edge.source) && steps.some(s => s.id === edge.target))
  for (const edge of flow) {
    const outs = flow.filter(e => e.source === edge.source), ins = flow.filter(e => e.target === edge.target)
    const plain = !edge.sourceHandle || edge.sourceHandle === 'source-1' || edge.sourceHandle === 'output'
    if (outs.length === 1 && ins.length === 1 && plain && box(edge.source).port !== box(edge.target).port && box(edge.source).x < box(edge.target).x) {
      // A wrapped plain chain moves to the next band on purpose.
      const wrapped = box(edge.target).x < box(edge.source).x
      if (!wrapped) issues.push(`bent chain ${edge.source}->${edge.target}`)
    }
  }
  // Every connection except a loop-back flows left to right; the jump from the end of one row to the start of the
  // next row of a wrapped workflow is the one forward connection that may point back to the left, always downwards.
  const loopBack = findLoopBackEdges(steps.map(node => node.id), flow)
  for (const edge of flow) {
    if (loopBack.has(edge.id)) continue
    if (box(edge.target).x <= box(edge.source).x && !(box(edge.target).y > box(edge.source).y + box(edge.source).height)) issues.push(`backwards ${edge.source}->${edge.target}`)
  }
  // Outputs of a branching step keep the order of its ports from top to bottom.
  const portOrder = (type: string, data: Record<string, unknown>) => type === 'condition' ? ['true', 'false'] : type === 'human_approval' ? ['approved', 'rejected'] : type === 'router' ? String(data.routes || '').split(',').map(r => r.trim()) : []
  for (const step of steps) {
    const order = portOrder(step.type, step.data as Record<string, unknown>)
    const outs = flow.filter(e => e.source === step.id && order.includes(e.sourceHandle ?? '') && !loopBack.has(e.id) && flow.filter(x => x.target === e.target).length === 1)
      .sort((a, b) => order.indexOf(a.sourceHandle!) - order.indexOf(b.sourceHandle!))
    for (let i = 1; i < outs.length; i++) {
      const [a, b] = [box(outs[i - 1].target), box(outs[i].target)]
      if (a.x === b.x && a.y >= b.y && outs[i - 1].sourceHandle !== outs[i].sourceHandle) issues.push(`port order ${step.id}: ${outs[i - 1].target} below ${outs[i].target}`)
    }
  }
  // No two connections between the same pair of neighbouring columns cross.
  const forward = flow.filter(e => !loopBack.has(e.id))
  for (let i = 0; i < forward.length; i++) for (let j = i + 1; j < forward.length; j++) {
    const [a, b] = [forward[i], forward[j]]
    if (a.source === b.source || a.target === b.target) continue
    if (box(a.source).x !== box(b.source).x || box(a.target).x !== box(b.target).x) continue
    // Two steps that both feed the same two steps cross however they are ordered.
    if (forward.some(e => e.source === a.source && e.target === b.target) || forward.some(e => e.source === b.source && e.target === a.target)) continue
    if ((box(a.source).y - box(b.source).y) * (box(a.target).y - box(b.target).y) < 0) issues.push(`crossing ${a.source}->${a.target} x ${b.source}->${b.target}`)
  }
  // Steps never pile up in one column: no column holds more than half of a workflow's steps once it has 8 or more.
  const perColumn = new Map<number, number>()
  for (const step of steps) perColumn.set(box(step.id).x, (perColumn.get(box(step.id).x) ?? 0) + 1)
  const tallest = Math.max(0, ...perColumn.values())
  if (steps.length >= 8 && tallest > Math.ceil(steps.length / 2)) issues.push(`${tallest} of ${steps.length} steps in one column`)
  return issues
}

describe('loops', () => {
  it('sets aside the loop-back connection and keeps the rest flowing left to right', () => {
    const n = (id: string, type = 'formula') => ({ id, type: type as WorkflowDefinition['nodes'][number]['type'], position: { x: 0, y: 0 }, data: {} })
    const d: WorkflowDefinition = {
      nodes: [n('start', 'manual_trigger'), n('draft', 'ai_agent'), n('review', 'human_approval'), n('send'), n('log')],
      edges: [
        { id: 'a', source: 'start', target: 'draft' }, { id: 'b', source: 'draft', target: 'review' },
        { id: 'c', source: 'review', target: 'send', sourceHandle: 'approved' },
        { id: 'loop', source: 'review', target: 'draft', sourceHandle: 'rejected' },
        { id: 'd', source: 'send', target: 'log' },
      ],
      variables: [],
    }
    expect([...findLoopBackEdges(d.nodes.map(x => x.id), d.edges)]).toEqual(['loop'])
    expect(problems(replaceWithTemplate({ definition: d } as Parameters<typeof replaceWithTemplate>[0]))).toEqual([])
  })
})

describe('every built-in template opens tidy', () => {
  for (const template of WORKFLOW_TEMPLATES) {
    it(template.id, () => {
      expect(problems(replaceWithTemplate(template))).toEqual([])
    })
  }
  it('replacing keeps every step, connection and setting', () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const laid = replaceWithTemplate(template)
      expect(laid.edges).toEqual(template.definition.edges)
      expect(laid.nodes.map(node => node.data)).toEqual(template.definition.nodes.map(node => node.data))
    }
  })
  it('adding a template below existing steps lays the template out and leaves existing steps where they are', () => {
    const current: WorkflowDefinition = { nodes: [{ id: 'mine', type: 'manual_trigger', position: { x: 5, y: 7 }, data: {} }], edges: [], variables: [] }
    const out = addTemplateToCanvas(current, WORKFLOW_TEMPLATES[0])
    expect(out.nodes[0].position).toEqual({ x: 5, y: 7 })
    expect(problems({ ...out, nodes: out.nodes.slice(1) })).toEqual([])
  })
})
