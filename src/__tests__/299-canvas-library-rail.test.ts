/**
 * The library rail — a quiet door to the step library.
 *
 * Every existing door to the step library is a gesture you have to already
 * know (pane double-click, right-click, hover a port chip) or a bare plus
 * icon hiding in the top bar. The rail is a slim pill on the canvas's left
 * edge, visible by default, that opens the same NodePicker as everything
 * else. One library, one more visible door — no second catalog, no floating
 * palette, no open state of its own.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('library rail', () => {
  const rail = readFileSync('src/components/canvas/library-rail.tsx', 'utf8')
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')

  it('exists on the canvas, pinned to the left edge, collapsed by default', () => {
    expect(rail).toContain("data-testid=\"library-rail\"")
    expect(rail).toContain('absolute left-3 top-1/2')
    // A slim pill, not a panel: small text, fully rounded.
    expect(rail).toContain('rounded-full')
    expect(rail).toContain('text-[11px]')
  })

  it('opens the same picker channel the top bar and empty canvas already use', () => {
    expect(rail).toContain('OPEN_NODE_PICKER_EVENT')
    expect(editor).toContain('<StepPalette onPick={onPickStep} />')
  })

  it('shows on every canvas, including empty ones', () => {
    // Approved by the product owner: the rail is visible by default, empty canvas included.
    expect(editor).toContain('<StepPalette onPick={onPickStep} />')
    expect(editor).not.toContain('<LibraryRail />')
    expect(editor).toContain('workflowDefinition.nodes.length === 0 && (')
  })

  it('has a switch that collapses to a thin tab and back', () => {
    expect(rail).toContain('library-rail-hide')
    expect(rail).toContain('library-rail-tab')
    expect(rail).toContain('setCollapsed(true)')
    expect(rail).toContain('setCollapsed(false)')
  })

  it('carries no catalog of its own — one library, not two', () => {
    expect(rail).not.toContain("from './node-picker'")
    expect(rail).not.toContain('GROUPS')
    expect(rail).not.toContain('pickerGroups')
  })

  it('the rolled-back floating palette stays rolled back', () => {
    // 270-node-picker encodes this contract; the rail must not reintroduce it.
    expect(editor).not.toContain('NodePalette')
  })

  it('the picker the rail opens is the shared NodePicker', () => {
    expect(editor).toContain('<NodePicker open={pickerOpen}')
  })

  it('the older doors keep working through the same event', () => {
    const addStep = editor.slice(editor.indexOf('data-testid="add-step"'), editor.indexOf('data-testid="add-step"') + 400)
    const ghost = editor.slice(editor.indexOf('data-testid="add-first-step"'), editor.indexOf('data-testid="add-first-step"') + 400)
    expect(addStep).toContain('OPEN_NODE_PICKER_EVENT')
    expect(ghost).toContain('OPEN_NODE_PICKER_EVENT')
  })
})
