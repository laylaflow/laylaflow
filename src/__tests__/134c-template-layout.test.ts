import { describe, it, expect } from 'bun:test'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { addTemplateToCanvas, replaceWithTemplate } from '@/lib/template-insert'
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
  return issues
}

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
