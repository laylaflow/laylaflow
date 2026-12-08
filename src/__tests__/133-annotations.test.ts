import { describe, it, expect } from 'bun:test'
import { addAnnotation, annotationsOf, cycleColor, frameAround, makeFrame, makeNote, membersOfFrame, moveAnnotation, removeAnnotation, updateAnnotation, MAX_ANNOTATIONS, MIN_NOTE, MAX_ANNOTATION_TEXT } from '@/lib/annotations'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { autoLayoutWorkflow } from '@/lib/canvas-editing'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, x: number, y: number, type = 'manual_trigger') => ({ id, type: type as never, position: { x, y }, data: {} })
const base = (): WorkflowDefinition => ({ nodes: [node('a', 100, 100), node('b', 400, 100, 'formula'), node('c', 900, 600, 'formula')], edges: [{ id: 'e', source: 'a', target: 'b' }], variables: [] })

describe('frames', () => {
  it('wraps steps with padding and title room', () => {
    const box = frameAround([{ id: 'a', position: { x: 100, y: 100 }, width: 200, height: 60 }])!
    expect(box.x).toBeLessThan(100)
    expect(box.y).toBeLessThan(100 - 28)
    expect(box.x + box.width).toBeGreaterThan(300)
    expect(box.y + box.height).toBeGreaterThan(160)
    expect(frameAround([])).toBeNull()
  })
  it('a frame around steps contains exactly those steps', () => {
    const def = base()
    const box = frameAround(def.nodes.slice(0, 2).map(n => ({ id: n.id, position: n.position })))!
    expect(membersOfFrame(box, def.nodes.map(n => ({ id: n.id, position: n.position })))).toEqual(['a', 'b'])
  })
  it('uses measured size for the centre test', () => {
    const frame = { x: 0, y: 0, width: 200, height: 100 }
    expect(membersOfFrame(frame, [{ id: 'big', position: { x: 150, y: 0 }, width: 400, height: 60 }])).toEqual([])
    expect(membersOfFrame(frame, [{ id: 'small', position: { x: 150, y: 0 }, width: 40, height: 40 }])).toEqual(['small'])
  })
})

describe('annotation edits', () => {
  it('adds, updates, recolours and removes without touching steps', () => {
    let def = base()
    const note = makeNote({ x: 10.4, y: 20.6 }, [])
    def = addAnnotation(def, note)
    expect(def.annotations).toHaveLength(1)
    expect(def.annotations![0].x).toBe(10)
    def = updateAnnotation(def, note.id, { text: 'hello', color: cycleColor('yellow') })
    expect(annotationsOf(def)[0].text).toBe('hello')
    expect(annotationsOf(def)[0].color).toBe('blue')
    def = removeAnnotation(def, note.id)
    expect(annotationsOf(def)).toEqual([])
    expect(def.nodes).toEqual(base().nodes)
  })
  it('enforces minimum size, text cap and the annotation limit', () => {
    let def = addAnnotation(base(), makeNote({ x: 0, y: 0 }, []))
    const id = def.annotations![0].id
    def = updateAnnotation(def, id, { width: 5, height: 5, text: 'x'.repeat(MAX_ANNOTATION_TEXT + 50) })
    expect(def.annotations![0].width).toBe(MIN_NOTE.width)
    expect(def.annotations![0].height).toBe(MIN_NOTE.height)
    expect(def.annotations![0].text.length).toBe(MAX_ANNOTATION_TEXT)
    let full = base()
    for (let i = 0; i < MAX_ANNOTATIONS + 5; i++) full = addAnnotation(full, makeNote({ x: i, y: 0 }, []))
    expect(full.annotations).toHaveLength(MAX_ANNOTATIONS)
  })
})

describe('moving', () => {
  it('a group carries the steps inside it and nothing else', () => {
    let def = base()
    const frame = makeFrame(frameAround(def.nodes.slice(0, 2).map(n => ({ id: n.id, position: n.position })))!, [])
    def = addAnnotation(def, frame)
    const moved = moveAnnotation(def, frame.id, 50, -20)
    expect(moved.nodes.find(n => n.id === 'a')!.position).toEqual({ x: 150, y: 80 })
    expect(moved.nodes.find(n => n.id === 'b')!.position).toEqual({ x: 450, y: 80 })
    expect(moved.nodes.find(n => n.id === 'c')!.position).toEqual({ x: 900, y: 600 })
    expect(moved.annotations![0].x).toBe(frame.x + 50)
    expect(moved.edges).toEqual(def.edges)
  })
  it('a note moves alone', () => {
    let def = base()
    const note = makeNote({ x: 90, y: 90 }, [])
    def = addAnnotation(def, note)
    const moved = moveAnnotation(def, note.id, 30, 30)
    expect(moved.nodes).toEqual(def.nodes)
    expect(moved.annotations![0].x).toBe(120)
  })
  it('an unknown id changes nothing', () => {
    const def = base()
    expect(moveAnnotation(def, 'nope', 5, 5)).toBe(def)
  })
})

describe('annotations never affect running or validating', () => {
  it('survive the save schema, and invalid ones are rejected', () => {
    const def = addAnnotation(addAnnotation(base(), makeNote({ x: 0, y: 0 }, [])), makeFrame({ x: 0, y: 0, width: 300, height: 200 }, []))
    const parsed = WorkflowDefinitionSchema.parse(def)
    expect(parsed.annotations).toHaveLength(2)
    expect(WorkflowDefinitionSchema.parse(base()).annotations).toBeUndefined()
    expect(WorkflowDefinitionSchema.safeParse({ ...base(), annotations: [{ id: 'x', kind: 'sticker', x: 0, y: 0, width: 10, height: 10, text: '', color: 'x' }] }).success).toBe(false)
    expect(WorkflowDefinitionSchema.safeParse({ ...base(), annotations: [{ id: 'x', kind: 'note', x: 0, y: 0, width: 10, height: 10, text: 'y'.repeat(2001), color: 'x' }] }).success).toBe(false)
  })
  it('auto-layout keeps them, and validation gives the same verdict with or without', () => {
    const def = addAnnotation(base(), makeNote({ x: 0, y: 0 }, []))
    const laid = autoLayoutWorkflow(def).annotations!
    expect(laid.map(a => [a.id, a.kind, a.text, a.color])).toEqual(def.annotations!.map(a => [a.id, a.kind, a.text, a.color]))
    const plain = validateWorkflowDAG(base())
    const withNotes = validateWorkflowDAG(def)
    expect(withNotes.isValid).toBe(plain.isValid)
    expect(withNotes.errors).toEqual(plain.errors)
  })
  it('the engine reads only nodes and edges from a definition', async () => {
    const engine = await Bun.file('src/services/execution-engine.ts').text()
    expect(engine).not.toContain('annotations')
  })
})
