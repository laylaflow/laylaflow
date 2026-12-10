import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { ADD_TOOL_BAR, APPROVAL_ACTION_BAR, estimatedCardSize, isEndStep, SETTING_BOX, stepAnchor, stepHeaderHeight, STEP_CARD_MIN_HEIGHT, STEP_CARD_WIDTH } from '@/lib/card-design'

// The reference card is a compact horizontal node. Settings remain in the existing inspector;
// AI plug ports and human approval actions keep their reserved space in auto-layout.

describe('card sizes', () => {
  it('uses the reference card width and compact header height', () => {
    expect(STEP_CARD_WIDTH).toBe(240)
    expect(STEP_CARD_MIN_HEIGHT).toBe(58)
    expect(estimatedCardSize({ type: 'delay', data: {} })).toEqual({ width: 240, height: 58 })
    expect(SETTING_BOX).toBe(0)
  })
  it('reserves room for AI plug controls and approval decisions', () => {
    expect(estimatedCardSize({ type: 'ai_agent', data: {} }).height).toBe(STEP_CARD_MIN_HEIGHT + ADD_TOOL_BAR)
    expect(estimatedCardSize({ type: 'human_approval', data: {} }).height).toBe(STEP_CARD_MIN_HEIGHT + APPROVAL_ACTION_BAR)
  })
  it('grows only when the output ports need additional vertical space', () => {
    expect(stepHeaderHeight(1)).toBe(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(3)).toBe(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(5)).toBeGreaterThan(STEP_CARD_MIN_HEIGHT)
  })
  it('the End card has no setting box and no outputs', () => {
    expect(isEndStep('respond_to_webhook')).toBe(true)
    expect(estimatedCardSize({ type: 'respond_to_webhook', data: {} }).height).toBe(STEP_CARD_MIN_HEIGHT)
  })
  it('ports sit in the middle of the header, so steps of different heights line up on them', () => {
    expect(stepAnchor('delay', {})).toBe(stepAnchor('ai_agent', {}))
    expect(stepAnchor('router', { routes: 'a,b,c,d,e' })).toBe(stepHeaderHeight(5) / 2)
  })
})

describe('card source', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
  const css = readFileSync('src/app/globals.css', 'utf8')
  it('renders the compact reference card without replacing the inspector', () => {
    expect(nodes).toContain('data-testid="workflow-node-card"')
    expect(nodes).toContain('min-h-[58px]')
    expect(nodes).toContain('width: 240')
    expect(nodes).toContain('OPEN_NODE_PROPERTIES_EVENT')
    expect(css).toContain('background: #252c37')
    expect(css).toContain('.lf-card-spine')
  })
  it('keeps the AI Agent plug controls', () => {
    expect(nodes).toContain('data-testid="add-subnode"')
  })
  it('keeps approve and reject actions wired to the existing event contract', () => {
    expect(nodes).toContain("decision: 'approved'")
    expect(nodes).toContain("decision: 'rejected'")
  })
  it('each output port keeps its existing handle id', () => {
    expect(nodes).toContain('data-testid={`output-port-${output.handle}`}')
    expect(nodes).toContain('id={output.handle}')
    expect(nodes).toContain('title={output.label}')
  })
})
