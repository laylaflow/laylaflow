import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { foldAttachments, readAttachments } from '@/lib/sub-nodes'
import { estimateWorkflowAiNodeTokenEstimate } from '@/services/ai-budget'

const read = (p: string) => readFileSync(join(import.meta.dir, '..', '..', p), 'utf8')
const tpl = STARTER_TEMPLATES.find(t => t.id === 'multi-agent-research-briefing')!

describe('canvas helper agents', () => {
  it('ships a free starter with a lead agent, two tools and helpers on', () => {
    expect(tpl).toBeDefined()
    expect(tpl.premium).toBeUndefined()
    expect(readAttachments(tpl.definition).issues).toEqual([])
    const ai = tpl.definition.nodes.find(n => n.id === 'ai')!
    expect(ai.data.allowDelegation).toBe(true)
    expect(tpl.definition.nodes.filter(n => n.type === 'tool').length).toBe(2)
  })
  it('keeps the helper switch on the step when sub-nodes are folded in', () => {
    expect(foldAttachments(tpl.definition).nodes.find(n => n.id === 'ai')!.data.allowDelegation).toBe(true)
  })
  it('counts the extra delegation tool in the budget estimate', () => {
    const data = { systemPrompt: 'x', prompt: 'y', toolBindings: [{ credentialId: 'c1', proposals: false }] }
    const plain = estimateWorkflowAiNodeTokenEstimate('ai_agent', data, {})!
    const helpers = estimateWorkflowAiNodeTokenEstimate('ai_agent', { ...data, allowDelegation: true }, {})!
    expect(helpers.estimatedInputTokens).toBeGreaterThan(plain.estimatedInputTokens)
  })
  it('gates helpers on the organization setting and lends read tools only', () => {
    const src = read('src/services/workflow-tools.ts')
    expect(src).toContain('loadAgentSettings(orgId)')
    expect(src).toContain("'DELEGATION_DISABLED'")
    expect(src).toContain("readTools: tools.filter(tool => !tool.name.startsWith('propose_action_'))")
    expect(read('src/services/node-executors/ai.ts')).toContain('delegation: node.data.allowDelegation === true')
    expect(read('src/services/dag-validator.ts')).toContain('allowDelegation === true')
  })
})
