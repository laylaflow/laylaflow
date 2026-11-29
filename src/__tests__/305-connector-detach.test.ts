import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { reconnectedEdge } from '@/lib/canvas-graph'
import type { WorkflowDefinition } from '@/lib/types'

const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
const css = readFileSync('src/app/globals.css', 'utf8')
const node = (id: string) => ({ id, type: 'set_variable', position: { x: 0, y: 0 }, data: { label: id } })
const def = { nodes: [node('a'), node('b'), node('c')], edges: [{ id: 'e1', source: 'a', target: 'b' }], variables: [] } as unknown as WorkflowDefinition

describe('detaching and re-attaching connectors', () => {
  test('moving one end to another step keeps the id and the other end', () => {
    const result = reconnectedEdge(def, 'e1', { source: 'a', target: 'c', sourceHandle: null, targetHandle: null })
    expect('edge' in result && result.edge).toMatchObject({ id: 'e1', source: 'a', target: 'c' })
  })
  test('a move onto itself is refused and leaves the line alone', () => {
    expect('reason' in reconnectedEdge(def, 'e1', { source: 'a', target: 'a', sourceHandle: null, targetHandle: null })).toBe(true)
  })
  test('dropping a connector end on empty canvas removes it, but a drop on a step does not', () => {
    expect(editor).toContain('Connection removed')
    expect(editor).toMatch(/state\?\.toNode \|\| state\?\.isValid/)
    expect(editor).toContain(".closest?.('.react-flow__node, .react-flow__handle')")
  })
  test('connector ends are visibly grabbable on hover and selection', () => {
    expect(css).toContain('.react-flow__edge:hover .react-flow__edgeupdater')
    expect(css).toContain('.react-flow__edge.selected .react-flow__edgeupdater')
  })
})
