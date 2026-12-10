import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { ADD_TOOL_BAR, APPROVAL_CARD_SIZE, estimatedCardSize, isEndStep, SETTING_BOX, stepAnchor, stepHeaderHeight, STEP_CARD_MIN_HEIGHT, STEP_CARD_WIDTH } from '@/lib/card-design'

describe('official LaylaFlow card geometry', () => {
  it('uses the horizontal reference card dimensions', () => {
    expect(STEP_CARD_WIDTH).toBe(260)
    expect(STEP_CARD_MIN_HEIGHT).toBe(72)
    expect(estimatedCardSize({ type: 'delay', data: {} })).toEqual({ width: 260, height: 72 })
    expect(SETTING_BOX).toBe(0)
  })
  it('reserves the existing AI plug strip and the diamond approval footprint', () => {
    expect(estimatedCardSize({ type: 'ai_agent', data: {} }).height).toBe(STEP_CARD_MIN_HEIGHT + ADD_TOOL_BAR)
    expect(APPROVAL_CARD_SIZE).toEqual({ width: 190, height: 190 })
    expect(estimatedCardSize({ type: 'human_approval', data: {} })).toEqual({ width: 190, height: 190 })
  })
  it('grows only when output ports need additional vertical space', () => {
    expect(stepHeaderHeight(1)).toBe(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(2)).toBe(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(3)).toBeGreaterThan(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(5)).toBeGreaterThan(stepHeaderHeight(3))
  })
  it('keeps terminal cards compact', () => {
    expect(isEndStep('respond_to_webhook')).toBe(true)
    expect(estimatedCardSize({ type: 'respond_to_webhook', data: {} })).toEqual({ width: 260, height: 72 })
  })
  it('aligns input anchors with the rendered card geometry', () => {
    expect(stepAnchor('delay', {})).toBe(stepAnchor('ai_agent', {}))
    expect(stepAnchor('human_approval', {})).toBe(95)
    expect(stepAnchor('router', { routes: 'a,b,c,d,e' })).toBe(stepHeaderHeight(5) / 2)
  })
})

describe('official card rendering contract', () => {
  const nodes = readFileSync('src/components/canvas/custom-nodes.tsx', 'utf8')
  const css = readFileSync('src/app/globals.css', 'utf8')
  it('renders horizontal dark cards with category spines and the existing inspector event', () => {
    expect(nodes).toContain('data-testid="workflow-node-card"')
    expect(nodes).toContain('min-h-[72px]')
    expect(nodes).toContain('width: isApproval ? 190 : 260')
    expect(nodes).toContain('OPEN_NODE_PROPERTIES_EVENT')
    expect(css).toContain('background: #252c37')
    expect(css).toContain('.lf-card-spine')
  })
  it('renders the human approval step as a diamond with branch-specific outputs', () => {
    expect(nodes).toContain('lf-approval-card')
    expect(nodes).toContain('index === 0 ? \'APPROVE\' : \'REJECT\'')
    expect(nodes).toContain('Position.Bottom')
    expect(nodes).toContain("handle: 'approved'")
    expect(nodes).toContain("handle: 'rejected'")
    expect(css).toContain('.lf-circuit-card.lf-approval-card::before')
  })
  it('keeps the existing AI Agent plug controls and node connection IDs', () => {
    expect(nodes).toContain('data-testid="add-subnode"')
    expect(nodes).toContain('data-testid={`output-port-${output.handle}`}')
    expect(nodes).toContain('id={output.handle}')
    expect(nodes).toContain('title={output.label}')
  })
})
