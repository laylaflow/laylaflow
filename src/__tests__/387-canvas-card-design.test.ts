import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { ADD_TOOL_BAR, estimatedCardSize, isEndStep, SETTING_BOX, stepAnchor, stepHeaderHeight, STEP_CARD_MIN_HEIGHT, STEP_CARD_WIDTH } from '@/lib/card-design'

// The canvas card: a header (icon, name, status, two-line summary) where the ports sit, a box with the step's key
// setting, an Add Tool bar on an AI Agent, and a plain End card that finishes the workflow.

describe('card sizes', () => {
  it('up to three outputs share the standard header; more make it taller', () => {
    expect(stepHeaderHeight(1)).toBe(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(3)).toBe(STEP_CARD_MIN_HEIGHT)
    expect(stepHeaderHeight(5)).toBeGreaterThan(STEP_CARD_MIN_HEIGHT)
  })
  it('a step card is its header plus the setting box; an AI Agent adds the Add Tool bar', () => {
    expect(estimatedCardSize({ type: 'delay', data: {} })).toEqual({ width: STEP_CARD_WIDTH, height: STEP_CARD_MIN_HEIGHT + SETTING_BOX })
    expect(estimatedCardSize({ type: 'ai_agent', data: {} }).height).toBe(STEP_CARD_MIN_HEIGHT + SETTING_BOX + ADD_TOOL_BAR)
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
  it('every step shows its key setting in a box that opens the settings', () => {
    expect(nodes).toContain('data-testid="step-setting"')
    expect(nodes).toContain('OPEN_NODE_PROPERTIES_EVENT')
  })
  it('the AI Agent has an Add Tool bar', () => {
    expect(nodes).toContain('data-testid="ai-add-tool"')
  })
  it('each output port names itself and keeps the id the engine relies on', () => {
    expect(nodes).toContain('data-testid={`output-port-${output.handle}`}')
    expect(nodes).toContain('title={output.name}')
  })
})
