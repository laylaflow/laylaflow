import { describe, it, expect } from 'bun:test'
import { remapNodeReferences, referencedNodeIds } from '@/lib/node-references'
import { createCanvasClipboard, instantiateCanvasClipboard, parseCanvasClipboard, pasteWarnings } from '@/lib/canvas-editing'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'
import { executeNode } from '@/services/execution-engine'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type: type as never, position: { x: 0, y: 0 }, data })

describe('remapNodeReferences', () => {
  const map = new Map([['node-old', 'node-new'], ['a-b', 'c-d']])
  it('rewrites bracket and template references, in nested settings too', () => {
    const out = remapNodeReferences({
      expression: '$["node-old"].total + $[\'node-old\'].tax',
      text: 'Hi {{ node-old.name }} and {{node-old}} and {{ trigger.name }}',
      nested: { list: ['{{ context.a-b.x }}', '$["other"].x'] },
      count: 3,
    }, map)
    expect(out.expression).toBe('$["node-new"].total + $[\'node-new\'].tax')
    expect(out.text).toBe('Hi {{ node-new.name }} and {{node-new}} and {{ trigger.name }}')
    expect((out.nested as { list: string[] }).list).toEqual(['{{ context.c-d.x }}', '$["other"].x'])
    expect(out.count).toBe(3)
  })
  it('leaves ids that are not copied, near-matches and pinned samples alone', () => {
    const data = { expression: '$["node-older"].x', text: '{{ node-old-x.y }}', plain: 'node-old', pinned: { text: '$["node-old"].x' } }
    const out = remapNodeReferences(data, map)
    expect(out).toEqual(data)
  })
  it('does not mutate its input', () => {
    const data = { expression: '$["node-old"]' }
    remapNodeReferences(data, map)
    expect(data.expression).toBe('$["node-old"]')
  })
})

describe('referencedNodeIds', () => {
  it('finds only known ids in either form and skips pinned', () => {
    const known = new Set(['x1', 'y2', 'z3'])
    const found = referencedNodeIds({ e: '$["x1"].a', t: '{{ y2.b }} {{ nope.c }}', pinned: { e: '$["z3"]' } }, known)
    expect([...found].sort()).toEqual(['x1', 'y2'])
  })
})

describe('branch copy and paste', () => {
  const source = (): WorkflowDefinition => ({
    nodes: [node('src', 'set_variable', { variableName: 'v', value: 1 }), node('f', 'formula', { expression: '$["src"].v * 2', note: '{{ src.v }}', credentialId: 'cred-1' }), node('g', 'formula', { expression: '$["f"].result + 1' })],
    edges: [{ id: 'e1', source: 'src', target: 'f' }, { id: 'e2', source: 'f', target: 'g' }],
    variables: [],
  })
  it('a pasted branch reads its own copy of the upstream step, and still runs', async () => {
    const clip = createCanvasClipboard(source(), ['f', 'g'], 'wf-1')
    const pasted = instantiateCanvasClipboard(clip)
    const [f, g] = pasted.nodes
    expect(g.data.expression).toBe(`$["${f.id}"].result + 1`)
    expect(f.data.expression).toBe('$["src"].v * 2') // not copied, so it still points at src
    // Run the pasted pair through the real engine, with src present.
    let context: Record<string, unknown> = { triggerData: {} }
    context = mergeWorkflowNodeOutput(context, 'src', { v: 5 })
    const rf = await executeNode({ ...f, data: resolveWorkflowTemplates(f.data, context) }, context, undefined, 5000)
    expect(rf.output.result).toBe(10)
    context = mergeWorkflowNodeOutput(context, f.id, rf.output)
    const rg = await executeNode({ ...g, data: resolveWorkflowTemplates(g.data, context) }, context, undefined, 5000)
    expect(rg.output.result).toBe(11)
  })
  it('copying both ends keeps the pasted pair wired to each other', () => {
    const clip = createCanvasClipboard(source(), ['src', 'f', 'g'], 'wf-1')
    const [s, f, g] = instantiateCanvasClipboard(clip).nodes
    expect(f.data.expression).toBe(`$["${s.id}"].v * 2`)
    expect(f.data.note).toBe(`{{ ${s.id}.v }}`)
    expect(g.data.expression).toBe(`$["${f.id}"].result + 1`)
  })
  it('records what was not copied, survives the clipboard text, and rejects junk', () => {
    const clip = createCanvasClipboard(source(), ['f', 'g'], 'wf-1')
    expect(clip.outsideRefs).toEqual([{ id: 'src', label: 'set_variable' }])
    const parsed = parseCanvasClipboard(JSON.stringify(clip))!
    expect(parsed.sourceWorkflowId).toBe('wf-1')
    expect(parsed.outsideRefs).toEqual(clip.outsideRefs)
    const bad = parseCanvasClipboard(JSON.stringify({ ...clip, outsideRefs: [1, { id: 5 }, null], sourceWorkflowId: 7 }))!
    expect(bad.outsideRefs).toBeUndefined()
    expect(bad.sourceWorkflowId).toBeUndefined()
  })
  it('warns about missing references and cross-workflow connections only when they apply', () => {
    const clip = createCanvasClipboard(source(), ['f', 'g'], 'wf-1')
    const sameWorkflow = pasteWarnings(clip, source(), 'wf-1')
    expect(sameWorkflow).toEqual({ missingReferences: [], connectionSteps: 0 })
    const other = pasteWarnings(clip, { nodes: [], edges: [], variables: [] }, 'wf-2')
    expect(other.missingReferences).toEqual(['set_variable'])
    expect(other.connectionSteps).toBe(1)
    const unknownSource = createCanvasClipboard(source(), ['f'])
    expect(pasteWarnings(unknownSource, { nodes: [], edges: [], variables: [] }, 'wf-2').connectionSteps).toBe(0)
  })
})

describe('references only rename the step a template starts with', () => {
  it('a field that shares a step id is left alone', () => {
    const data = { to: '{{ webhook.trigger.email }}', body: '{{ email.sent }} and {{ context.email.sent }}' }
    const renamed = remapNodeReferences(data, new Map([['email', 'email-2']]))
    expect(renamed.to).toBe('{{ webhook.trigger.email }}')
    expect(renamed.body).toBe('{{ email-2.sent }} and {{ context.email-2.sent }}')
    expect([...referencedNodeIds(data, new Set(['webhook', 'email']))].sort()).toEqual(['email', 'webhook'])
    expect([...referencedNodeIds({ to: '{{ webhook.trigger.email }}' }, new Set(['webhook', 'email']))]).toEqual(['webhook'])
  })
})
