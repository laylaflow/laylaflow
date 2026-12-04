import { describe, expect, test } from 'bun:test'
import { WorkflowNodeSchema } from '@/lib/validations'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { PORT_REGISTRY, computeEdgeTypeVerdicts } from '@/lib/typed-ports'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { validateCanvasConnection } from '@/lib/canvas-graph'
import { pickerGroups, groupNodes } from '@/lib/node-picker'
import { get } from '@/services/node-executor-registry'
import { readConversationTurn } from '@/services/node-executors/triggers'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } })
const edge = (id: string, source: string, target: string, sourceHandle?: string) => ({ id, source, target, ...(sourceHandle ? { sourceHandle } : {}) })
const lazy = WorkflowNodeSchema as unknown as { _def?: { getter?: () => unknown }; _zod?: { def?: { getter?: () => unknown } } }
const inner = (lazy._def?.getter ?? lazy._zod?.def?.getter)!() as { shape: { type: { options: string[] } } }
const types = inner.shape.type.options

describe('canvas readiness', () => {
  test('every node type has a port entry', () => {
    expect(types.filter(type => !PORT_REGISTRY[type])).toEqual([])
  })
  test('the only node types that cannot run are the retired ones', () => {
    expect(types.filter(type => getNodeRuntimeSupport(type) === 'unsupported').sort()).toEqual(['glass_node', 'loop'])
  })
  test('every executor-backed node type has a registered executor', () => {
    expect(types.filter(type => getNodeRuntimeSupport(type) === 'executor' && !get(type))).toEqual([])
  })
  test('conversation trigger is offered in the trigger picker', () => {
    const all = pickerGroups('trigger').flatMap(group => groupNodes(group, 'trigger')).map(config => config.type)
    expect(all).toContain('conversation_trigger')
  })
  test('endings on actions, replies, approvals and failure branches are not dead ends', () => {
    const result = validateWorkflowDAG({
      nodes: [node('t', 'webhook_trigger'), node('h', 'http_request', { url: 'https://example.com' }), node('a', 'human_approval'), node('r', 'respond_to_webhook'), node('f', 'set_variable', { variableName: 'x', value: '1' })],
      edges: [edge('1', 't', 'h'), edge('2', 'h', 'a'), edge('3', 'a', 'r', 'approved'), edge('4', 'h', 'f', 'error')],
    } as never)
    expect(result.warnings.filter(w => w.includes('dead end'))).toEqual([])
  })
  test('a data step whose result goes nowhere is still flagged', () => {
    const result = validateWorkflowDAG({ nodes: [node('t', 'manual_trigger'), node('f', 'formula', { expression: '1' })], edges: [edge('1', 't', 'f')] } as never)
    expect(result.warnings.some(w => w.includes("'f'") && w.includes('dead end'))).toBe(true)
  })
  test('an HTTP response feeding a loop is not a type mismatch', () => {
    const verdicts = computeEdgeTypeVerdicts({ nodes: [node('h', 'http_request'), node('i', 'iterator', { items: '{{ h.body.orders }}' })], edges: [edge('e', 'h', 'i')] } as never)
    expect(verdicts[0].verdict).not.toBe('mismatch')
  })
  test('loop and router settings explain what to fill in', () => {
    const result = validateWorkflowDAG({
      nodes: [node('t', 'manual_trigger'), node('loop1', 'iterator'), node('rt', 'router', { routes: 'a,b', defaultRoute: 'zzz' })],
      edges: [edge('1', 't', 'loop1'), edge('2', 'loop1', 'rt')],
    } as never)
    const text = result.errors.join('\n')
    expect(text).toContain('List to go through')
    expect(text).toContain('Path to take when nothing matches')
    expect(text).toContain('a, b')
  })
  test('conversation trigger connects like any trigger', () => {
    const def = { nodes: [node('c', 'conversation_trigger'), node('r', 'respond_to_webhook')], edges: [] as never[] }
    expect(validateCanvasConnection({ source: 'c', target: 'r', sourceHandle: null, targetHandle: null } as never, def as never)).toBeNull()
  })
})

describe('conversation trigger input', () => {
  test('reads a WhatsApp delivery', () => {
    const turn = readConversationTurn({ socialEvents: [{ kind: 'message', direction: 'inbound', platform: 'whatsapp', senderId: '2348012345678', text: ' Hi there ' }] }, 'messenger')
    expect(turn).toEqual({ message: 'Hi there', customerId: '2348012345678', channel: 'whatsapp' })
  })
  test('maps Facebook to the messenger channel', () => {
    expect(readConversationTurn({ socialEvents: [{ kind: 'message', direction: 'inbound', platform: 'facebook', senderId: 'u1', text: 'yo' }] }, 'whatsapp')?.channel).toBe('messenger')
  })
  test('reads a Telegram update', () => {
    expect(readConversationTurn({ message: { text: 'hello', chat: { id: 4411 } } }, 'whatsapp')).toEqual({ message: 'hello', customerId: '4411', channel: 'telegram' })
  })
  test('reads a plain posted message and falls back to the node channel', () => {
    expect(readConversationTurn({ message: 'price?', customerId: 'c9' }, 'whatsapp')).toEqual({ message: 'price?', customerId: 'c9', channel: 'whatsapp' })
  })
  test('ignores outbound echoes and empty input', () => {
    expect(readConversationTurn({ socialEvents: [{ kind: 'message', direction: 'outbound', platform: 'whatsapp', senderId: 'x', text: 'sent' }] }, 'whatsapp')).toBeNull()
    expect(readConversationTurn({}, 'whatsapp')).toBeNull()
  })
})
