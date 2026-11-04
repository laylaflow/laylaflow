import { describe, expect, it } from 'bun:test'
import { resolveCanvasDropConfig, validateCanvasConnection, validateWebhookNodePath } from '@/lib/canvas-graph'
import type { WorkflowDefinition } from '@/lib/types'

const workflow = (nodes: WorkflowDefinition['nodes'], edges: WorkflowDefinition['edges'] = []): WorkflowDefinition => ({ nodes, edges, variables: [] })
const node = (id: string, type: WorkflowDefinition['nodes'][number]['type'], data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data })

describe('canvas graph safety', () => {
  it('rejects malformed, oversized, unknown, and hidden drag payloads', () => {
    expect(resolveCanvasDropConfig('{')).toBeNull()
    expect(resolveCanvasDropConfig('x'.repeat(16_385))).toBeNull()
    expect(resolveCanvasDropConfig(JSON.stringify({ type: 'not_a_node' }))).toBeNull()
    expect(resolveCanvasDropConfig(JSON.stringify({ type: 'loop' }))).toBeNull()
  })

  it('uses canonical node defaults rather than trusting drag payload data', () => {
    const config = resolveCanvasDropConfig(JSON.stringify({ type: 'manual_trigger', defaultData: { admin: true, label: 'Injected' } }))
    expect(config?.type).toBe('manual_trigger')
    expect(config?.defaultData).toEqual({ label: 'Manual Trigger' })
  })

  it('validates webhook paths against the real single-segment ingress contract', () => {
    expect(validateWebhookNodePath('new-lead')).toBeNull()
    expect(validateWebhookNodePath('new_lead-2')).toBeNull()
    expect(validateWebhookNodePath('')).toContain('required')
    expect(validateWebhookNodePath('/new-lead')).toContain('one path segment')
    expect(validateWebhookNodePath('new/lead')).toContain('one path segment')
    expect(validateWebhookNodePath('new lead')).toContain('one path segment')
    expect(validateWebhookNodePath('x'.repeat(201))).toContain('200 characters')
    expect(validateWebhookNodePath(null)).toContain('required')
  })

  it('rejects self-connections and connections into triggers', () => {
    const def = workflow([node('t', 'manual_trigger'), node('a', 'http_request')])
    expect(validateCanvasConnection({ source: 'a', target: 'a' }, def)).toContain('itself')
    expect(validateCanvasConnection({ source: 'a', target: 't' }, def)).toContain('Trigger nodes')
  })

  it('requires explicit condition and router output handles', () => {
    const conditionDef = workflow([node('c', 'condition'), node('a', 'http_request')])
    expect(validateCanvasConnection({ source: 'c', target: 'a' }, conditionDef)).toContain('true or false')
    expect(validateCanvasConnection({ source: 'c', target: 'a', sourceHandle: 'true' }, conditionDef)).toBeNull()

    const routerDef = workflow([node('r', 'router', { routes: 'yes,no' }), node('a', 'http_request')])
    expect(validateCanvasConnection({ source: 'r', target: 'a', sourceHandle: 'primary' }, routerDef)).toContain('configured router output')
    expect(validateCanvasConnection({ source: 'r', target: 'a', sourceHandle: 'yes' }, routerDef)).toBeNull()
  })

  it('rejects duplicate edges and cycles', () => {
    const duplicateDef = workflow([node('a', 'manual_trigger'), node('b', 'http_request')], [{ id: 'e1', source: 'a', target: 'b', sourceHandle: 'source-1' }])
    expect(validateCanvasConnection({ source: 'a', target: 'b', sourceHandle: 'source-1' }, duplicateDef)).toContain('already exists')

    const cycleDef = workflow([node('a', 'manual_trigger'), node('b', 'http_request'), node('c', 'http_request')], [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'c' },
    ])
    expect(validateCanvasConnection({ source: 'c', target: 'b' }, cycleDef)).toContain('create a cycle')
  })
})
