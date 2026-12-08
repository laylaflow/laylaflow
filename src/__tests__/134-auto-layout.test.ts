import { describe, it, expect } from 'bun:test'
import { autoLayoutWorkflow } from '@/lib/auto-layout'
import { frameAround, makeFrame, makeNote, membersOfFrame, addAnnotation } from '@/lib/annotations'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, x = 0, y = 0) => ({ id, type: 'formula' as never, position: { x, y }, data: { id } })
const edge = (s: string, t: string) => ({ id: `${s}-${t}`, source: s, target: t })
const def = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[]): WorkflowDefinition => ({ nodes, edges, variables: [] })
const pos = (d: WorkflowDefinition, id: string) => d.nodes.find(n => n.id === id)!.position

/** Count pairs of edges between the same two layers that cross. */
function crossings(d: WorkflowDefinition) {
  let count = 0
  const es = d.edges
  for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
    const [a, b] = [es[i], es[j]]
    if (pos(d, a.source).x !== pos(d, b.source).x || pos(d, a.target).x !== pos(d, b.target).x) continue
    if ((pos(d, a.source).y - pos(d, b.source).y) * (pos(d, a.target).y - pos(d, b.target).y) < 0) count++
  }
  return count
}

describe('plain layout', () => {
  it('puts steps in layers left to right and never overlaps two steps', () => {
    const d = autoLayoutWorkflow(def([node('a'), node('b'), node('c'), node('d')], [edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')]))
    expect(pos(d, 'a').x).toBeLessThan(pos(d, 'b').x)
    expect(pos(d, 'b').x).toBe(pos(d, 'c').x)
    expect(pos(d, 'd').x).toBeGreaterThan(pos(d, 'b').x)
    const keys = d.nodes.map(n => `${n.position.x},${n.position.y}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('removes avoidable crossings', () => {
    // a->d, b->c are drawn crossed in the input order (c before d).
    const crossed = def([node('a'), node('b'), node('c'), node('d')], [edge('a', 'd'), edge('b', 'c')])
    const d = autoLayoutWorkflow(crossed)
    expect(crossings(d)).toBe(0)
  })
  it('is deterministic and leaves data, edges and variables alone', () => {
    const input = def([node('a'), node('b'), node('c')], [edge('a', 'b'), edge('b', 'c')])
    const once = autoLayoutWorkflow(input), twice = autoLayoutWorkflow(input)
    expect(once).toEqual(twice)
    expect(once.edges).toEqual(input.edges)
    expect(once.nodes.map(n => n.data)).toEqual(input.nodes.map(n => n.data))
    expect(input.nodes[0].position).toEqual({ x: 0, y: 0 })
  })
  it('handles cycles, unknown endpoints and an empty workflow', () => {
    expect(autoLayoutWorkflow(def([], [])).nodes).toEqual([])
    const d = autoLayoutWorkflow(def([node('a'), node('b')], [edge('a', 'b'), edge('b', 'a'), edge('a', 'ghost')]))
    expect(d.nodes).toHaveLength(2)
    expect(Number.isFinite(pos(d, 'a').x) && Number.isFinite(pos(d, 'b').y)).toBe(true)
  })
})

describe('groups', () => {
  // Two parallel branches; the first branch's steps sit in a frame.
  const build = () => {
    const base = def([node('a', 0, 0), node('b1', 300, 0), node('b2', 600, 0), node('c1', 300, 200), node('c2', 600, 200)], [edge('a', 'b1'), edge('b1', 'b2'), edge('a', 'c1'), edge('c1', 'c2')])
    const box = frameAround(base.nodes.filter(n => n.id.startsWith('b')).map(n => ({ id: n.id, position: n.position })))!
    return addAnnotation(base, makeFrame(box, [], 'Branch B'))
  }
  it('each frame wraps exactly its own steps afterwards, and no other step', () => {
    const d = autoLayoutWorkflow(build())
    const frame = d.annotations!.find(a => a.kind === 'group')!
    const inside = membersOfFrame(frame, d.nodes.map(n => ({ id: n.id, position: n.position })))
    expect(inside.sort()).toEqual(['b1', 'b2'])
  })
  it('keeps frames from overlapping each other', () => {
    let d = build()
    const cBox = frameAround(d.nodes.filter(n => n.id.startsWith('c')).map(n => ({ id: n.id, position: n.position })))!
    d = addAnnotation(d, makeFrame(cBox, d.annotations!, 'Branch C'))
    const out = autoLayoutWorkflow(d)
    const [f1, f2] = out.annotations!.filter(a => a.kind === 'group')
    const overlap = f1.x < f2.x + f2.width && f2.x < f1.x + f1.width && f1.y < f2.y + f2.height && f2.y < f1.y + f1.height
    expect(overlap).toBe(false)
    expect(membersOfFrame(f1, out.nodes.map(n => ({ id: n.id, position: n.position }))).length).toBeGreaterThan(0)
    expect(membersOfFrame(f2, out.nodes.map(n => ({ id: n.id, position: n.position }))).length).toBeGreaterThan(0)
  })
  it('measured sizes decide membership', () => {
    const base = def([node('a', 0, 0)], [])
    const d = addAnnotation(base, makeFrame({ x: -10, y: -10, width: 240, height: 140 }, [], 'G'))
    const out = autoLayoutWorkflow(d, { a: { width: 200, height: 64 } })
    expect(membersOfFrame(out.annotations![0], out.nodes.map(n => ({ id: n.id, position: n.position, width: 200, height: 64 }))).length).toBe(1)
  })
  it('a note keeps its offset from the nearest step', () => {
    let d = def([node('a', 0, 0), node('b', 300, 0)], [edge('b', 'a')])
    const note = { ...makeNote({ x: 310, y: -120 }, []), width: 220, height: 130 }
    d = addAnnotation(d, note)
    const out = autoLayoutWorkflow(d)
    const before = { dx: note.x - 300, dy: note.y - 0 }
    const after = out.annotations![0]
    expect({ dx: after.x - pos(out, 'b').x, dy: after.y - pos(out, 'b').y }).toEqual(before)
  })
  it('an empty frame is left where it is', () => {
    const d = addAnnotation(def([node('a', 0, 0)], []), makeFrame({ x: 2000, y: 2000, width: 300, height: 200 }, [], 'Empty'))
    expect(autoLayoutWorkflow(d).annotations![0]).toMatchObject({ x: 2000, y: 2000, width: 300, height: 200 })
  })
})

describe('long chains wrap instead of becoming one thin line', () => {
  const chain = (n: number) => {
    const ids = Array.from({ length: n }, (_, i) => `s${i}`)
    return def(ids.map(id => node(id)), ids.slice(1).map((id, i) => edge(ids[i], id)))
  }
  it('keeps a short chain on one row', () => {
    const d = autoLayoutWorkflow(chain(6))
    expect(new Set(d.nodes.map(n => n.position.y)).size).toBe(1)
  })
  it('wraps a long chain onto rows that fit a screen, in reading order, with no overlap', () => {
    const d = autoLayoutWorkflow(chain(15))
    const rows = [...new Set(d.nodes.map(n => n.position.y))].sort((a, b) => a - b)
    expect(rows.length).toBeGreaterThanOrEqual(3)
    expect(Math.max(...d.nodes.map(n => n.position.x))).toBeLessThanOrEqual(80 + 5 * 280)
    // Reading order: left to right along a row, then the next row starts back at the left.
    const firstOfRow2 = d.nodes.find(n => n.position.y === rows[1])!
    const index = Number(firstOfRow2.id.slice(1))
    expect(pos(d, `s${index - 1}`).y).toBe(rows[0])
    expect(firstOfRow2.position.x).toBe(pos(d, 's0').x)
    for (let i = 1; i < 15; i++) {
      const [a, b] = [pos(d, `s${i - 1}`), pos(d, `s${i}`)]
      expect(b.y > a.y || (b.y === a.y && b.x > a.x)).toBe(true)
    }
    expect(new Set(d.nodes.map(n => `${n.position.x},${n.position.y}`)).size).toBe(15)
  })
  it('gives a band with branches enough height for them', () => {
    const base = chain(9)
    const d = autoLayoutWorkflow({ ...base, nodes: [...base.nodes, node('x')], edges: [...base.edges, edge('s0', 'x')] })
    expect(new Set(d.nodes.map(n => `${n.position.x},${n.position.y}`)).size).toBe(10)
  })
})
