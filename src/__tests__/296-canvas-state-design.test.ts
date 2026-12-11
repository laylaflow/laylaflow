/**
 * Canvas state design — "calm canvas, loud state".
 *
 * Two behaviors in this slice:
 *  1. Double-click on the empty pane opens the same "add a step" picker as the
 *     right-click menu, and the picked step lands where the person double-clicked.
 *     Node double-click keeps opening the inline editor, and a double-click that
 *     dragged the view is navigation, not a request to add.
 *  2. A step's left spine speaks the run state while an execution is selected
 *     (emerald done, rose error, amber running with a pulse, violet waiting) and
 *     falls back to the step-type color when the canvas is idle.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { pickStatus, spineAccentColor, STATUS_SPINE_COLOR } from '@/components/canvas/execution-status-badge'

describe('status spine accent', () => {
  it('falls back to the step-type color when the canvas is idle', () => {
    expect(spineAccentColor(null, '#64748b')).toEqual({ color: '#64748b', pulse: false })
  })

  it('speaks the run state for every execution status, pulsing only while running', () => {
    const statuses = ['success', 'error', 'running', 'waiting', 'skipped', 'pending', 'timeout'] as const
    for (const status of statuses) {
      const accent = spineAccentColor(status, '#64748b')
      expect(accent.color).toBe(STATUS_SPINE_COLOR[status])
      expect(accent.pulse).toBe(status === 'running')
    }
  })

  it('keeps the spine palette aligned with the badge palette', () => {
    // waiting is the violet "human in the loop" state on both surfaces; success is emerald.
    expect(STATUS_SPINE_COLOR.waiting).toBe('#8b5cf6')
    expect(STATUS_SPINE_COLOR.success).toBe('#10b981')
    expect(STATUS_SPINE_COLOR.error).toBe('#f43f5e')
    expect(STATUS_SPINE_COLOR.running).toBe('#f59e0b')
  })

  it('spine status picking stays consistent with the badge logic', () => {
    // The spine reads the same store map through pickStatus: in-flight wins over terminal.
    expect(pickStatus([{ status: 'success' }, { status: 'running' }])).toBe('running')
    expect(pickStatus([{ status: 'success' }, { status: 'error' }])).toBe('error')
    expect(pickStatus([])).toBeNull()
  })
})

describe('pane double-click adds a step', () => {
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
  const handler = editor.slice(editor.indexOf('const onCanvasDoubleClick'), editor.indexOf('// The property panel edits one node'))

  it('listens for double-clicks on the editor wrapper', () => {
    expect(editor).toContain('onDoubleClick={onCanvasDoubleClick}')
  })

  it('only the empty pane counts — steps keep their inline editor', () => {
    expect(handler).toContain("contains('react-flow__pane')")
    expect(editor).toContain('expandInline(node.id)')
  })

  it('opens the same picker as the right-click menu, with the step landing where clicked', () => {
    expect(handler).toContain('openAddPicker(false)')
    expect(handler).toContain('screenToFlowPosition')
    expect(handler).toContain('addAfterRef.current = { at:')
  })

  it('a double-click that dragged the view is navigation, not a request to add', () => {
    expect(handler).toContain('> 5')
  })
})

describe('step card spine wiring', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')

  it('the left spine uses the shared status accent and pulses while running', () => {
    expect(nodes).toContain('useNodeExecutionStatus(id)')
    expect(nodes).toContain("spineAccentColor(executionStatus, isApproval ? '#f59e0b' : accent)")
    expect(nodes).toContain('spine.pulse')
  })

  it('the circular badge stays mounted next to the spine', () => {
    expect(nodes).toContain('<ExecutionStatusBadge nodeId={id} />')
  })
})
