import { describe, expect, it } from 'bun:test'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { getNodeRuntimeSupport, NODE_CATEGORIES } from '@/lib/node-config'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import type { WorkflowDefinition } from '@/lib/types'

const definition = (type: string): WorkflowDefinition => ({
  nodes: [
    { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    { id: 'action', type: type as WorkflowDefinition['nodes'][number]['type'], position: { x: 100, y: 0 }, data: { url: 'https://example.com' } },
  ],
  edges: [{ id: 'edge-1', source: 'trigger', target: 'action' }],
  variables: [],
})

describe('workflow node type contract', () => {
  it('rejects unregistered node types before workflow activation', () => {
    const result = validateWorkflowDAG(definition('ghost_executor'))
    expect(result.isValid).toBe(false)
    expect(result.errors.some(error => error.includes("Unsupported node type 'ghost_executor'"))).toBe(true)
  })

  it('keeps registered node types available to validation', () => {
    const result = validateWorkflowDAG(definition('http_request'))
    expect(result.errors.some(error => error.includes('Unsupported node type'))).toBe(false)
  })

  it('rejects registered legacy types that are not executable', () => {
    for (const type of ['loop']) {
      const result = validateWorkflowDAG(definition(type))
      expect(result.isValid).toBe(false)
      expect(result.errors.some(error => error.includes('not executable'))).toBe(true)
    }
  })

  it('keeps the catalog runtime contract aligned with actual executors and adapters', () => {
    const special = new Set(['sub_workflow', 'human_approval', 'manual_handoff', 'chat_model', 'memory', 'tool'])
    for (const category of NODE_CATEGORIES) {
      for (const node of category.nodeTypes) {
        const support = getNodeRuntimeSupport(node.type)
        expect(support).toBeDefined()
        if (support === 'executor') expect(getNodeExecutor(node.type)).toBeDefined()
        if (support === 'orchestrated') expect(special.has(node.type)).toBe(true)
        if (support === 'adapter') expect(['trigger', 'action', 'transform', 'wait']).toContain(node.type)
      }
    }
  })

  it('requires every catalogued node to declare a property editor in the canonical definition', () => {
    const supportedEditors = new Set([
      'trigger', 'action', 'condition', 'ai', 'transform', 'code',
      'loop', 'wait', 'merge', 'delay', 'advanced', 'memory', 'tool', 'integration',
    ])
    const seen = new Set<string>()
    for (const category of NODE_CATEGORIES) {
      for (const node of category.nodeTypes) {
        expect(supportedEditors.has(node.editor)).toBe(true)
        expect(node.defaultData).toBeDefined()
        expect(typeof node.defaultData.label).toBe('string')
        expect(seen.has(node.type)).toBe(false)
        seen.add(node.type)
      }
    }
    expect(seen.size).toBeGreaterThan(0)
  })
})
