import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { clampMenuPosition } from '@/lib/canvas-context-menu'

const read = (p: string) => readFileSync(p, 'utf8')

describe('canvas right-click menu', () => {
  it('keeps the menu on screen by flipping it up or left near the edges', () => {
    const size = { width: 208, height: 220 }
    const viewport = { width: 1000, height: 700 }
    expect(clampMenuPosition(100, 100, size, viewport)).toEqual({ left: 100, top: 100 })
    expect(clampMenuPosition(900, 100, size, viewport)).toEqual({ left: 692, top: 100 })
    expect(clampMenuPosition(100, 650, size, viewport)).toEqual({ left: 100, top: 430 })
    expect(clampMenuPosition(5, 5, { width: 2000, height: 2000 }, viewport)).toEqual({ left: 8, top: 8 })
  })

  it('offers the step and connection actions', () => {
    const menu = read('src/components/canvas/canvas-context-menu.tsx')
    for (const id of ['context-edit', 'context-rename', 'context-duplicate', 'context-copy', 'context-add-note', 'context-toggle-disabled', 'context-delete', 'context-delete-edge', 'context-pane-add-step', 'context-pane-add-note', 'context-pane-paste', 'context-pane-fit']) expect(menu).toContain(`data-testid="${id}"`)
    expect(menu).toContain("event.key === 'Escape'")
  })

  it('the canvas opens it on right-click of a step or connection and reuses its own actions', () => {
    const canvas = read('src/components/canvas/canvas-editor.tsx')
    expect(canvas).toContain('onNodeContextMenu={onNodeContextMenu}')
    expect(canvas).toContain('onEdgeContextMenu={onEdgeContextMenu}')
    expect(canvas).toContain('<CanvasContextMenu')
    expect(canvas).toContain('copyNodeIds([nodeId])')
    expect(canvas).toContain('onAddNote={addNoteNextTo}')
    // Delete offers Undo, and the toolbar Copy still copies the selection.
    expect(canvas).toContain("toast.success('Step deleted', { action: { label: 'Undo', onClick: undo } })")
    expect(canvas).toContain('copyNodeIds(nodes.filter(node => node.selected).map(node => node.id))')
  })

  it('empty-canvas right-click: caught on the wrapper, and a drag (pan) does not open it', () => {
    const canvas = read('src/components/canvas/canvas-editor.tsx')
    expect(canvas).toContain('onContextMenu={onCanvasContextMenu}')
    expect(canvas).toContain("classList?.contains('react-flow__pane')")
    expect(canvas).toContain('Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5')
    expect(canvas).toContain('addAfterRef.current = { at }')
    expect(canvas).toContain('placeAt ?? screenToFlowPosition')
  })
})
