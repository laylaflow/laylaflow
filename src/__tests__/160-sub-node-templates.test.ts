/**
 * The starter templates that use the Chat Model, Memory and Tool plug-ins: they must be valid, ask for the
 * right things in Finish setup, keep their plugs when inserted, and fold into the steps the engine runs.
 */
import { describe, expect, it } from 'bun:test'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { catalogShape, addTemplateToCanvas, describeSetupItem, templateSetup } from '@/lib/template-insert'
import { remainingSetup, setupPatches } from '@/lib/template-setup-apply'
import { foldAttachments, isSubNodeType, readAttachments, readToolIntegration, TOOL_INTEGRATIONS } from '@/lib/sub-nodes'
import { stripTemplateSecrets } from '@/lib/template-sanitize'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { TEMPLATE_CATALOG } from '@/lib/template-catalog'
import type { WorkflowDefinition } from '@/lib/types'

const IDS = ['ai-support-reply-with-memory', 'github-pr-reviewer-with-tool', 'ops-research-assistant-all-plugins']
const get = (id: string) => STARTER_TEMPLATES.find(t => t.id === id)!
const values = { aiCredentials: { openai: 'ai-o', anthropic: 'ai-a' }, toolCredentials: { github: 'gh1', google_sheets: 'sh1', notion: 'nt1' }, slackCredentialId: 'sl1' }
const applied = (def: WorkflowDefinition, v = values): WorkflowDefinition => {
  const next = structuredClone(def)
  for (const { nodeId, patch } of setupPatches(def, v)) Object.assign(next.nodes.find(n => n.id === nodeId)!.data, patch)
  return next
}

describe('plug-in templates exist and are free starters', () => {
  it('all three are present, free, and have a sample input', () => {
    for (const id of IDS) { const t = get(id); expect(t).toBeDefined(); expect(t.premium).toBeUndefined(); expect(t.sampleInput).toBeDefined() }
  })
  it('together they use every plug-in type, each plugged into an AI step with no loose ends', () => {
    const used = new Set<string>()
    for (const id of IDS) {
      const def = get(id).definition
      const found = readAttachments(def)
      expect(found.issues).toEqual([])
      expect(found.valid.length).toBe(def.nodes.filter(n => isSubNodeType(n.type)).length)
      for (const n of def.nodes) if (isSubNodeType(n.type)) used.add(n.type)
    }
    expect([...used].sort()).toEqual(['chat_model', 'memory', 'tool'])
  })
  it('every Tool names a known app, and none of the templates ship a connection or a secret', () => {
    for (const id of IDS) for (const n of get(id).definition.nodes) {
      if (n.type === 'tool') expect(TOOL_INTEGRATIONS.includes(readToolIntegration(n.data))).toBe(true)
      if (n.type === 'tool' || n.type === 'chat_model') expect(n.data.credentialId).toBe('')
    }
  })
  it('anything that posts goes through a person first', () => {
    for (const id of IDS) {
      const def = get(id).definition
      const slack = def.nodes.find(n => n.type === 'slack_message')!
      expect(def.edges.some(e => e.target === slack.id && def.nodes.find(n => n.id === e.source)?.type === 'human_approval')).toBe(true)
    }
  })
})

describe('Finish setup asks for the right things', () => {
  it('asks for the plugged-in model key, never the AI step\'s own', () => {
    for (const id of IDS) {
      const def = get(id).definition
      const key = templateSetup(def).find(i => i.kind === 'ai_key')!
      expect(key.nodeIds).toEqual(['model'])
      expect(key.nodeIds.includes('ai')).toBe(false)
    }
  })
  it('asks for one connection per Tool and nothing for Memory', () => {
    expect(templateSetup(get('github-pr-reviewer-with-tool').definition).find(i => i.kind === 'tool')!.nodeIds).toEqual(['github-tool'])
    expect(templateSetup(get('ops-research-assistant-all-plugins').definition).find(i => i.kind === 'tool')!.nodeIds.sort()).toEqual(['notion-tool', 'sheets-tool'])
    expect(templateSetup(get('ai-support-reply-with-memory').definition).some(i => i.kind === 'tool')).toBe(false)
    for (const id of IDS) expect(templateSetup(get(id).definition).every(i => !i.nodeIds.includes('memory'))).toBe(true)
  })
  it('the Needs line reads in plain words', () => {
    expect(templateSetup(get('ops-research-assistant-all-plugins').definition).map(describeSetupItem)).toContain('2 app connections for tools')
  })
  it('an ordinary AI step with no plug-in still asks for its own key', () => {
    const plain = { nodes: [{ id: 'a', type: 'ai_agent', position: { x: 0, y: 0 }, data: { provider: 'openai', credentialId: '' } }], edges: [] }
    expect(templateSetup(plain as never).find(i => i.kind === 'ai_key')!.nodeIds).toEqual(['a'])
  })
})

describe('setup patches', () => {
  it('put the right key on each model and the right connection on each tool, by app', () => {
    const patches = new Map(setupPatches(get('ops-research-assistant-all-plugins').definition, values).map(p => [p.nodeId, p.patch]))
    expect(patches.get('model')).toEqual({ credentialId: 'ai-a' })
    expect(patches.get('sheets-tool')).toEqual({ credentialId: 'sh1' })
    expect(patches.get('notion-tool')).toEqual({ credentialId: 'nt1' })
    expect(patches.has('ai')).toBe(false)
    expect(setupPatches(get('ai-support-reply-with-memory').definition, values).find(p => p.nodeId === 'model')!.patch).toEqual({ credentialId: 'ai-o' })
  })
  it('never overwrite a connection already chosen, and skip a Tool with no known app', () => {
    const def = structuredClone(get('github-pr-reviewer-with-tool').definition)
    def.nodes.find(n => n.id === 'github-tool')!.data.credentialId = 'mine'
    def.nodes.find(n => n.id === 'model')!.data.credentialId = 'mine2'
    expect(setupPatches(def, values).some(p => p.nodeId === 'github-tool' || p.nodeId === 'model')).toBe(false)
    const blank = structuredClone(get('github-pr-reviewer-with-tool').definition)
    delete blank.nodes.find(n => n.id === 'github-tool')!.data.integration
    expect(setupPatches(blank, values).some(p => p.nodeId === 'github-tool')).toBe(false)
  })
  it('leave nothing missing except what lives in the AI step itself', () => {
    for (const id of IDS) {
      const def = get(id).definition
      expect(remainingSetup(def, setupPatches(def, values)).map(i => i.kind)).toEqual([])
    }
  })
})

describe('a run sees the folded step', () => {
  it('passes validation once set up, and the AI step gets the model, memory and tools', () => {
    for (const id of IDS) expect(validateWorkflowDAG(applied(get(id).definition), {}).isValid).toBe(true)
    const folded = foldAttachments(applied(get('ops-research-assistant-all-plugins').definition))
    expect(folded.nodes.some(n => isSubNodeType(n.type))).toBe(false)
    const ai = folded.nodes.find(n => n.id === 'ai')!.data
    expect(ai.provider).toBe('anthropic')
    expect(ai.credentialId).toBe('ai-a')
    expect(ai.memoryRecall).toEqual({ scopes: 'both', limit: 5 })
    expect(ai.toolBindings).toEqual([{ credentialId: 'sh1', proposals: false }, { credentialId: 'nt1', proposals: false }])
  })
  it('the PR reviewer may only propose, so its Tool allows change requests but nothing writes directly', () => {
    const ai = foldAttachments(applied(get('github-pr-reviewer-with-tool').definition)).nodes.find(n => n.id === 'ai')!.data
    expect(ai.toolBindings).toEqual([{ credentialId: 'gh1', proposals: true }])
  })
  it('without setup the template is flagged for the missing connection instead of running without it', () => {
    const result = validateWorkflowDAG(get('github-pr-reviewer-with-tool').definition, {})
    expect(result.isValid).toBe(false)
  })
})

describe('using the templates on a canvas', () => {
  it('inserting keeps every plug attached, with fresh ids', () => {
    const current: WorkflowDefinition = { nodes: [{ id: 'x', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } }], edges: [], variables: [] }
    for (const id of IDS) {
      const out = addTemplateToCanvas(current, get(id))
      const found = readAttachments(out)
      expect(found.issues).toEqual([])
      expect(found.valid.length).toBe(get(id).definition.edges.filter(e => e.sourceHandle === 'attach').length)
      expect(out.nodes.some(n => n.id === 'model')).toBe(false)
    }
  })
  it('sharing as a team template clears the model key and tool connection, so setup asks again', () => {
    const filled = applied(get('ops-research-assistant-all-plugins').definition)
    const clean = stripTemplateSecrets(filled).definition
    for (const n of clean.nodes) if (n.type === 'chat_model' || n.type === 'tool') expect(n.data.credentialId).toBe('')
    expect(clean.nodes.find(n => n.id === 'sheets-tool')!.data.integration).toBe('google_sheets')
  })
})

describe('the gallery listing', () => {
  it('counts steps, not plug-ins, and shows step icons only', () => {
    const shape = catalogShape(get('ops-research-assistant-all-plugins').definition)
    expect(shape.nodeCount).toBe(6)
    expect(shape.edgeCount).toBe(6)
    expect(shape.nodeTypes).toEqual(['manual_trigger', 'ai_agent', 'human_approval', 'slack_message', 'human_approval'])
    const entry = TEMPLATE_CATALOG.find(t => t.id === 'ops-research-assistant-all-plugins')!
    expect(entry.nodeCount).toBe(6)
    expect(entry.needs).toContain('2 app connections for tools')
  })
})
