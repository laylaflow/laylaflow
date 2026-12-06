import { describe, it, expect } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { addTemplateToCanvas, replaceWithTemplate } from '@/lib/template-insert'
import { findLoopBackEdges } from '@/lib/auto-layout'
import { isSubNodeType } from '@/lib/sub-nodes'
import { DEFAULT_NODE_SIZE } from '@/lib/annotations'
import type { WorkflowDefinition } from '@/lib/types'

// Every built-in template opens laid out by Tidy: no two steps overlap, and every plain step-after-step connection
// is a straight horizontal line.

function problems(d: WorkflowDefinition) {
  const steps = d.nodes.filter(node => !isSubNodeType(node.type))
  const box = (id: string) => { const p = d.nodes.find(node => node.id === id)!.position; return { ...p, ...DEFAULT_NODE_SIZE } }
  const issues: string[] = []
  for (let i = 0; i < steps.length; i++) for (let j = i + 1; j < steps.length; j++) {
    const a = box(steps[i].id), b = box(steps[j].id)
    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) issues.push(`overlap ${steps[i].id}/${steps[j].id}`)
  }
  const flow = d.edges.filter(edge => steps.some(s => s.id === edge.source) && steps.some(s => s.id === edge.target))
  for (const edge of flow) {
    const outs = flow.filter(e => e.source === edge.source), ins = flow.filter(e => e.target === edge.target)
    const plain = !edge.sourceHandle || edge.sourceHandle === 'source-1' || edge.sourceHandle === 'output'
    if (outs.length === 1 && ins.length === 1 && plain && box(edge.source).y !== box(edge.target).y && box(edge.source).x < box(edge.target).x) {
      // A wrapped plain chain moves to the next band on purpose.
      const wrapped = box(edge.target).x < box(edge.source).x
      if (!wrapped) issues.push(`bent chain ${edge.source}->${edge.target}`)
    }
  }
  // Every connection except a loop-back flows left to right (a wrapped plain chain may start the next band).
  const loopBack = findLoopBackEdges(steps.map(node => node.id), flow)
  const isChain = loopBack.size === 0 && flow.every(edge => flow.filter(e => e.source === edge.source).length === 1 && flow.filter(e => e.target === edge.target).length === 1)
  for (const edge of flow) {
    if (loopBack.has(edge.id)) continue
    if (box(edge.target).x <= box(edge.source).x && !(isChain && box(edge.target).y > box(edge.source).y)) issues.push(`backwards ${edge.source}->${edge.target}`)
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
