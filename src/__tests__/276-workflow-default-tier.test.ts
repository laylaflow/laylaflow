import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { applyDefaultModelTier } from '@/lib/ai-tier-constants'
import { foldAttachments } from '@/lib/sub-nodes'
import { WorkflowDefinitionSchema } from '@/lib/validations'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
const def = (defaultModelTier: unknown, nodes = [node('a', 'ai_agent'), node('b', 'ai_agent', { modelTier: 'reasoning' }), node('c', 'http_request')]) => ({ nodes, edges: [], variables: [], defaultModelTier })

describe('workflow default model tier', () => {
  test('applies to AI agent steps with no tier of their own, never to others', () => {
    const out = applyDefaultModelTier(def('fast'))
    expect(out.nodes.map(n => n.data.modelTier)).toEqual(['fast', 'reasoning', undefined])
  })
  test("a step's own tier always wins", () => {
    expect(applyDefaultModelTier(def('fast')).nodes[1].data.modelTier).toBe('reasoning')
  })
  test('does nothing without a valid default and returns the same object', () => {
    const none = def(undefined)
    expect(applyDefaultModelTier(none)).toBe(none)
    const bad = def('turbo')
    expect(applyDefaultModelTier(bad)).toBe(bad)
  })
  test('a tier set by a plugged-in Chat Model counts as the step own tier', () => {
    const folded = foldAttachments({
      nodes: [node('agent', 'ai_agent'), node('model', 'chat_model', { provider: 'anthropic', modelTier: 'reasoning' })],
      edges: [{ id: 'e', source: 'model', target: 'agent', targetHandle: 'model' }],
    } as never) as { nodes: Array<{ id: string; type: string; data: Record<string, unknown> }> }
    const withDefault = applyDefaultModelTier({ ...folded, defaultModelTier: 'fast' })
    expect(withDefault.nodes[0].data.modelTier).toBe('reasoning')
  })
  test('the definition schema keeps a valid default and refuses an invalid one', () => {
    expect(WorkflowDefinitionSchema.safeParse({ nodes: [], edges: [], variables: [], defaultModelTier: 'balanced' })).toMatchObject({ success: true, data: { defaultModelTier: 'balanced' } })
    expect(WorkflowDefinitionSchema.safeParse({ nodes: [], edges: [], variables: [], defaultModelTier: 'turbo' }).success).toBe(false)
  })
  test('the engine applies the default after folding sub-nodes', () => {
    expect(readFileSync('src/services/execution-engine.ts', 'utf8')).toContain('applyDefaultModelTier(foldAttachments(stripStepNotes(bypassDisabledSteps(storedDefinition))))')
  })
})
