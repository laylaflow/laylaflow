import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { bridgesForFolded, carriedMembers, collapseGroup, COLLAPSED_PILL, expandGroup, hiddenNodeIds, moveAnnotation } from '@/lib/annotations'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, x: number, y: number) => ({ id, type: 'set_variable', position: { x, y }, data: { label: id } }) as never
const definition = (): WorkflowDefinition => ({
  nodes: [node('a', 0, 0), node('b', 300, 0), node('c', 300, 100), node('d', 700, 0)],
  edges: [
    { id: 'e1', source: 'a', target: 'b' },
    { id: 'e2', source: 'b', target: 'c' },
    { id: 'e3', source: 'c', target: 'd' },
  ] as never,
  variables: [],
  annotations: [{ id: 'g', kind: 'group', x: 250, y: -40, width: 300, height: 260, text: 'Welcome emails', color: 'green' }],
})

describe('folding a group', () => {
  test('remembers the steps inside, hides them, and expands back exactly', () => {
    const folded = collapseGroup(definition(), 'g')
    const group = folded.annotations![0]
    expect(group.collapsed).toBe(true)
    expect(new Set(group.members)).toEqual(new Set(['b', 'c']))
    expect(hiddenNodeIds(folded)).toEqual(new Set(['b', 'c']))
    const expanded = expandGroup(folded, 'g')
    expect(expanded.annotations![0]).toEqual(definition().annotations![0])
    expect(hiddenNodeIds(expanded).size).toBe(0)
  })

  test('folding never changes the steps or connections, so the workflow runs the same', () => {
    const before = definition()
    const folded = collapseGroup(before, 'g')
    expect(folded.nodes).toEqual(before.nodes)
    expect(folded.edges).toEqual(before.edges)
  })

  test('an empty group cannot be folded, and a missing group is ignored', () => {
    const empty = { ...definition(), annotations: [{ id: 'g', kind: 'group' as const, x: 2000, y: 2000, width: 200, height: 140, text: '', color: 'blue' }] }
    expect(collapseGroup(empty, 'g').annotations![0].collapsed).toBeUndefined()
    expect(collapseGroup(definition(), 'nope')).toEqual(definition())
  })

  test('draws lines from outside steps to the pill, once each, in the right direction', () => {
    const bridges = bridgesForFolded(collapseGroup(definition(), 'g'))
    expect(bridges.map(b => b.key).sort()).toEqual(['g:in:a', 'g:out:d'])
    const incoming = bridges.find(b => b.key === 'g:in:a')!
    expect(incoming.to).toEqual({ x: 250, y: -40 + COLLAPSED_PILL.height / 2 })
    const outgoing = bridges.find(b => b.key === 'g:out:d')!
    expect(outgoing.from).toEqual({ x: 250 + COLLAPSED_PILL.width, y: -40 + COLLAPSED_PILL.height / 2 })
  })

  test('moving a folded group carries the remembered steps and ignores deleted ones', () => {
    const folded = collapseGroup(definition(), 'g')
    const moved = moveAnnotation(folded, 'g', 50, 20)
    expect(moved.nodes.find(n => n.id === 'b')!.position).toEqual({ x: 350, y: 20 })
    expect(moved.nodes.find(n => n.id === 'a')!.position).toEqual({ x: 0, y: 0 })
    expect(carriedMembers(folded.annotations![0], folded.nodes.filter(n => n.id !== 'c') as never)).toEqual(['b'])
  })

  test('the saved shape passes the workflow schema, so folding survives saving', () => {
    const parsed = WorkflowDefinitionSchema.safeParse(JSON.parse(JSON.stringify(collapseGroup(definition(), 'g'))))
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.annotations![0]).toMatchObject({ collapsed: true })
  })

  test('the canvas hides folded steps and offers fold and expand buttons', () => {
    const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(editor).toContain('nodes={visibleNodes}')
    expect(editor).toContain('hiddenNodeIds(workflowDefinition)')
    const layer = readFileSync('src/components/canvas/annotations-layer.tsx', 'utf8')
    for (const marker of ['annotation-fold', 'annotation-expand', 'annotation-group-folded', 'folded-bridges']) expect(layer).toContain(marker)
  })
})
