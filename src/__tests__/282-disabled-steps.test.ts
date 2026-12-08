import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { bypassDisabledSteps, canDisableStep, isStepDisabled } from '@/lib/disabled-steps'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data }) as WorkflowDefinition['nodes'][number]
const edge = (id: string, source: string, target: string, extra: Record<string, string> = {}) => ({ id, source, target, ...extra })
const def = (nodes: WorkflowDefinition['nodes'], edges: WorkflowDefinition['edges']): WorkflowDefinition => ({ nodes, edges, variables: [] })

describe('disabled steps', () => {
  it('never lets triggers, approvals and branching steps be disabled', () => {
    for (const type of ['manual_trigger', 'webhook_trigger', 'schedule_trigger', 'event_trigger', 'human_approval', 'condition', 'router', 'loop', 'merge']) {
      expect(canDisableStep(type)).toBe(false)
      expect(isStepDisabled(node('x', type, { disabled: true }))).toBe(false)
    }
    expect(canDisableStep('ai_agent')).toBe(true)
    expect(canDisableStep('slack_message')).toBe(true)
  })

  it('returns the very same definition when nothing is disabled', () => {
    const d = def([node('a', 'manual_trigger'), node('b', 'ai_agent')], [edge('e1', 'a', 'b')])
    expect(bypassDisabledSteps(d)).toBe(d)
  })

  it('joins the connections around a disabled step and drops it', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('ai', 'ai_agent', { disabled: true }), node('s', 'slack_message')],
      [edge('e1', 't', 'ai'), edge('e2', 'ai', 's')],
    )
    const out = bypassDisabledSteps(d)
    expect(out.nodes.map(n => n.id)).toEqual(['t', 's'])
    expect(out.edges).toEqual([{ id: 'e1~e2', source: 't', target: 's' }])
    expect(d.nodes.length).toBe(3) // the saved workflow is untouched
  })

  it('handles chains of disabled steps, branch handles and fan-out', () => {
    const d = def(
      [node('c', 'condition'), node('a', 'ai_agent', { disabled: true }), node('b', 'mapper', { disabled: true }), node('x', 'slack_message'), node('y', 'gmail_send')],
      [edge('e1', 'c', 'a', { sourceHandle: 'true' }), edge('e2', 'a', 'b'), edge('e3', 'b', 'x'), edge('e4', 'b', 'y')],
    )
    const out = bypassDisabledSteps(d)
    expect(out.nodes.map(n => n.id).sort()).toEqual(['c', 'x', 'y'])
    expect(out.edges.map(e => `${e.source}:${e.sourceHandle ?? ''}>${e.target}`).sort()).toEqual(['c:true>x', 'c:true>y'])
  })

  it('a disabled last step just ends the path, and a disabled node ahead of an approval keeps the approval', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('f', 'format_social', { disabled: true }), node('ap', 'human_approval'), node('s', 'slack_message', { disabled: true })],
      [edge('e1', 't', 'f'), edge('e2', 'f', 'ap'), edge('e3', 'ap', 's')],
    )
    const out = bypassDisabledSteps(d)
    expect(out.nodes.map(n => n.id)).toEqual(['t', 'ap'])
    expect(out.edges.map(e => `${e.source}>${e.target}`)).toEqual(['t>ap'])
  })

  it('the engine bypasses disabled steps before folding sub-nodes and validating', () => {
    const engine = readFileSync('src/services/execution-engine.ts', 'utf8')
    expect(engine).toContain('applyDefaultModelTier(foldAttachments(stripStepNotes(bypassDisabledSteps(storedDefinition))))')
  })

  it('the canvas shows disabled steps and offers Disable/Enable only where it is allowed', () => {
    const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
    expect(nodes).toContain('data-testid="node-disabled-mark"')
    expect(nodes).toContain('isStepDisabled(')
    const canvas = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(canvas).toContain('canDisableStep(nodeType)')
    expect(canvas).toContain('updateNodeData(nodeId, { disabled })')
  })
})
