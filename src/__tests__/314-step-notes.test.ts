import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readStepNote, stripStepNotes, STEP_NOTE_MAX } from '@/lib/step-notes'

const read = (p: string) => readFileSync(join(import.meta.dir, '..', '..', p), 'utf8')

describe('step notes', () => {
  it('reads a trimmed, bounded note', () => {
    expect(readStepNote({ note: '  why  ' })).toBe('why')
    expect(readStepNote({ note: 5 })).toBe('')
    expect(readStepNote(undefined)).toBe('')
    expect(readStepNote({ note: 'x'.repeat(999) }).length).toBe(STEP_NOTE_MAX)
  })
  it('removes notes from what the engine runs, without touching other data', () => {
    const def: { nodes: Array<{ id: string; data: Record<string, unknown> }>; edges: Array<Record<string, unknown>> } = { nodes: [{ id: 'a', data: { url: 'u', note: 'uses {{ missing.field }}' } }, { id: 'b', data: { x: 1 } }], edges: [] }
    const out = stripStepNotes(def)
    expect(out.nodes[0].data).toEqual({ url: 'u' })
    expect(out.nodes[1]).toBe(def.nodes[1])
    expect(def.nodes[0].data.note).toContain('missing')
    expect(stripStepNotes({ nodes: [{ id: 'b', data: {} }] }).nodes[0].id).toBe('b')
  })
  it('is stripped in the engine and shown on the card and panel', () => {
    expect(read('src/services/workflow-template.ts')).toContain('pinned|note')
    expect(read('src/services/execution-engine.ts')).toContain('stripStepNotes(bypassDisabledSteps(storedDefinition))')
    expect(read('src/components/canvas/custom-nodes.tsx')).toContain('step-note')
    expect(read('src/components/canvas/property-panel.tsx')).toContain('step-note-field')
  })
})
