import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextDisabledState, setStepsDisabled } from '@/lib/disabled-steps'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
const read = (p: string) => readFileSync(join(import.meta.dir, '..', '..', p), 'utf8')

describe('nextDisabledState', () => {
  it('disables a mixed group, skipping steps that can never be disabled', () => {
    const r = nextDisabledState([node('a', 'http_request'), node('t', 'trigger'), node('c', 'condition')])
    expect(r).toEqual({ ids: ['a'], disabled: true })
  })
  it('enables when every eligible step is already off', () => {
    expect(nextDisabledState([node('a', 'http_request', { disabled: true }), node('b', 'set_variable', { disabled: true })])).toEqual({ ids: ['a', 'b'], disabled: false })
  })
  it('disables all when only some are off', () => {
    expect(nextDisabledState([node('a', 'http_request', { disabled: true }), node('b', 'set_variable')])?.disabled).toBe(true)
  })
  it('does nothing when nothing can be disabled', () => {
    expect(nextDisabledState([node('t', 'trigger')])).toBeNull()
  })
})

describe('setStepsDisabled', () => {
  const def = { nodes: [node('a', 'http_request', { url: 'x' }), node('t', 'trigger'), node('b', 'set_variable', { disabled: true })] } as never
  it('sets the flag in one change and leaves protected steps alone', () => {
    const out = setStepsDisabled(def, ['a', 't'], true) as { nodes: Array<{ id: string; data: Record<string, unknown> }> }
    expect(out.nodes[0].data).toEqual({ url: 'x', disabled: true })
    expect(out.nodes[1].data).toEqual({})
  })
  it('removes the flag when enabling', () => {
    const out = setStepsDisabled(def, ['b'], false) as { nodes: Array<{ data: Record<string, unknown> }> }
    expect('disabled' in out.nodes[2].data).toBe(false)
  })
})

describe('canvas wiring', () => {
  const editor = read('src/components/canvas/canvas-editor.tsx')
  const menu = read('src/components/canvas/canvas-context-menu.tsx')
  it('keeps a multi-selection on right-click and routes bulk actions', () => {
    expect(editor).toContain('const inSelection = Boolean(node.selected)')
    expect(editor).toContain('onBulk={(action, ids)')
    expect(menu).toContain('context-multi-delete')
    expect(menu).toContain('context-multi-toggle-disabled')
  })
  it('D toggles disabled and is ignored while typing or with modifiers', () => {
    expect(editor).toContain("!mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd'")
    expect(editor.indexOf('if (editing) return')).toBeLessThan(editor.indexOf("event.key.toLowerCase() === 'd'"))
  })
})
