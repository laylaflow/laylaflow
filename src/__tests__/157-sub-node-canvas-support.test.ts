import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@/lib/types'
import { computeWorkflowCostEstimate } from '@/lib/workflow-cost-estimate'
import { autoLayoutWorkflow, cloneCanvasSelection, createCanvasClipboard } from '@/lib/canvas-editing'
import { computeEdgeTypeVerdicts } from '@/lib/typed-ports'
import { applyChatModelFields } from '@/lib/sub-nodes'
import { getNodeTypeConfig, NODE_CATEGORIES } from '@/lib/node-config'

// Everything around the engine that reads a workflow also has to understand a Chat Model plugged into a step:
// cost, layout, copy and paste, and connection type checks.

const node = (id: string, type: string, data: Record<string, unknown> = {}, x = 0, y = 0): WorkflowNode => ({ id, type: type as WorkflowNode['type'], position: { x, y }, data })
const edge = (id: string, source: string, target: string, extra: Partial<WorkflowEdge> = {}): WorkflowEdge => ({ id, source, target, ...extra })
const plug = (id: string, source: string, target: string) => edge(id, source, target, { sourceHandle: 'attach', targetHandle: 'model' })
const def = (): WorkflowDefinition => ({
  nodes: [node('hook', 'webhook_trigger', { path: 'x' }), node('ai', 'ai_agent', { provider: 'openai', model: 'gpt-4o-mini', userMessage: 'hi', maxTokens: 1000 }), node('after', 'set_variable', {}), node('cm', 'chat_model', { provider: 'openai', model: 'gpt-4o', maxTokens: 1000 }, 500, 500)],
  edges: [edge('e1', 'hook', 'ai'), edge('e2', 'ai', 'after'), plug('e3', 'cm', 'ai')],
  variables: [],
})

describe('cost', () => {
  test('a step is priced with the plugged-in model, not the one typed into the step', () => {
    const plugged = computeWorkflowCostEstimate(def())
    const without = computeWorkflowCostEstimate({ ...def(), nodes: def().nodes.filter(n => n.id !== 'cm'), edges: def().edges.filter(e => e.id !== 'e3') })
    expect(plugged.nodes).toHaveLength(1)
    expect(plugged.nodes[0].nodeId).toBe('ai')
    expect(plugged.totalUsd).not.toBeNull()
    expect(plugged.totalUsd!).toBeGreaterThan(without.totalUsd!)
  })
  test('the sub-node itself is not counted as an AI step', () => {
    expect(computeWorkflowCostEstimate(def()).aiNodeCount).toBe(1)
  })
  test('the cost chip applies the same rule as the engine', () => {
    expect(applyChatModelFields({ model: 'gpt-4o-mini', userMessage: 'hi' }, { model: 'gpt-4o' })).toEqual({ model: 'gpt-4o', userMessage: 'hi' })
    expect(applyChatModelFields({ model: 'gpt-4o-mini' }, undefined)).toEqual({ model: 'gpt-4o-mini' })
  })
})

describe('layout', () => {
  test('the sub-node hangs below its step and the flow is laid out as if it were not there', () => {
    const withSub = autoLayoutWorkflow(def())
    const plain = autoLayoutWorkflow({ ...def(), nodes: def().nodes.filter(n => n.id !== 'cm'), edges: def().edges.filter(e => e.id !== 'e3') })
    for (const id of ['hook', 'ai', 'after']) expect(withSub.nodes.find(n => n.id === id)!.position).toEqual(plain.nodes.find(n => n.id === id)!.position)
    const ai = withSub.nodes.find(n => n.id === 'ai')!.position, cm = withSub.nodes.find(n => n.id === 'cm')!.position
    expect(cm.y).toBeGreaterThan(ai.y + 60)
    expect(Math.abs(cm.x - ai.x)).toBeLessThan(120)
    expect(withSub.nodes.map(n => n.id).sort()).toEqual(['after', 'ai', 'cm', 'hook'])
  })
})

describe('copy and paste', () => {
  test('copying a step brings its Chat Model and the plug-in connection along', () => {
    const clip = createCanvasClipboard(def(), ['ai'])
    expect(clip.nodes.map(n => n.id).sort()).toEqual(['ai', 'cm'])
    expect(clip.edges.map(e => e.id)).toEqual(['e3'])
  })
  test('duplicating gives the copy its own Chat Model, plugged into the copy', () => {
    const copy = cloneCanvasSelection(def(), ['ai'])
    const ai = copy.nodes.find(n => n.type === 'ai_agent')!, cm = copy.nodes.find(n => n.type === 'chat_model')!
    expect(ai.id).not.toBe('ai'); expect(cm.id).not.toBe('cm')
    expect(copy.edges).toHaveLength(1)
    expect(copy.edges[0]).toMatchObject({ source: cm.id, target: ai.id, sourceHandle: 'attach', targetHandle: 'model' })
  })
  test('copying only the Chat Model copies just that', () => {
    expect(createCanvasClipboard(def(), ['cm']).nodes.map(n => n.id)).toEqual(['cm'])
  })
})

describe('connection type checks', () => {
  test('a plug-in connection is not given a data type verdict', () => {
    expect(computeEdgeTypeVerdicts(def()).map(v => v.edgeId)).not.toContain('e3')
  })
})

describe('where a Chat Model can be added', () => {
  test('it has a node config for the editor, but is not in the node library', () => {
    expect(getNodeTypeConfig('chat_model')?.label).toBe('Chat Model')
    expect(NODE_CATEGORIES.flatMap(category => category.nodeTypes).some(type => type.type === 'chat_model')).toBe(false)
  })
  test('the canvas draws plug-in connections dashed and offers a "+" under an empty port', () => {
    const edges = readFileSync('src/components/canvas/flow-edge.tsx', 'utf8')
    expect(edges).toContain("strokeDasharray: '5 4'")
    expect(edges).toContain('attach: AttachEdge')
    const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
    expect(nodes).toContain('data-testid="add-subnode"')
    expect(nodes).toContain('chat_model: ChatModelNode')
    expect(readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')).toContain("type: isPortHandle(edge.targetHandle) ? 'attach' : 'flow'")
  })
})
