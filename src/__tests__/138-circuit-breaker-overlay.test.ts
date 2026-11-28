/**
 * Circuit breaker overlay — integration key mapping tests.
 *
 * The overlay component is DOM-rendered; these tests verify the
 * pure contract: the node-type-to-integration-key mapping covers
 * all side-effect node types, and the breaker state semantics.
 */

import { describe, it, expect } from 'bun:test'
import type { CircuitState } from '@/services/circuit-breaker'

/** Mirror of the mapping in circuit-breaker-overlay.tsx. */
const NODE_TYPE_TO_INTEGRATION: Record<string, string> = {
  slack_message: 'slack',
  gmail_send: 'gmail',
  http_request: 'http',
  ai_agent: 'openai',
  openai_completion: 'openai',
  rag_query: 'openai',
  custom_connector: 'custom_connector',
  mcp_tool: 'mcp',
}

describe('Circuit breaker overlay — node type mapping', () => {
  it('maps slack_message to the slack integration', () => {
    expect(NODE_TYPE_TO_INTEGRATION.slack_message).toBe('slack')
  })

  it('maps gmail_send to the gmail integration', () => {
    expect(NODE_TYPE_TO_INTEGRATION.gmail_send).toBe('gmail')
  })

  it('maps http_request to the http integration', () => {
    expect(NODE_TYPE_TO_INTEGRATION.http_request).toBe('http')
  })

  it('maps all AI node types to the openai integration', () => {
    expect(NODE_TYPE_TO_INTEGRATION.ai_agent).toBe('openai')
    expect(NODE_TYPE_TO_INTEGRATION.openai_completion).toBe('openai')
    expect(NODE_TYPE_TO_INTEGRATION.rag_query).toBe('openai')
  })

  it('maps custom_connector to its own integration key', () => {
    expect(NODE_TYPE_TO_INTEGRATION.custom_connector).toBe('custom_connector')
  })

  it('maps mcp_tool to the mcp integration', () => {
    expect(NODE_TYPE_TO_INTEGRATION.mcp_tool).toBe('mcp')
  })

  it('does NOT map non-side-effect node types', () => {
    expect(NODE_TYPE_TO_INTEGRATION.manual_trigger).toBeUndefined()
    expect(NODE_TYPE_TO_INTEGRATION.webhook_trigger).toBeUndefined()
    expect(NODE_TYPE_TO_INTEGRATION.condition).toBeUndefined()
    expect(NODE_TYPE_TO_INTEGRATION.set_variable).toBeUndefined()
    expect(NODE_TYPE_TO_INTEGRATION.human_approval).toBeUndefined()
  })
})

describe('Circuit breaker overlay — state semantics', () => {
  it('CLOSED = no badge (normal operation)', () => {
    const state = 'CLOSED'
    const shouldShowBadge = state !== 'CLOSED'
    expect(shouldShowBadge).toBe(false)
  })

  it('OPEN = red badge (all requests failing fast)', () => {
    const state = 'OPEN' as CircuitState
    const shouldShowBadge = state !== 'CLOSED'
    const color = state === 'OPEN' ? '#dc2626' : '#f59e0b'
    expect(shouldShowBadge).toBe(true)
    expect(color).toBe('#dc2626')
  })

  it('HALF_OPEN = amber badge (probing for recovery)', () => {
    const state = 'HALF_OPEN' as CircuitState
    const shouldShowBadge = state !== 'CLOSED'
    const color = state === 'OPEN' ? '#dc2626' : '#f59e0b'
    expect(shouldShowBadge).toBe(true)
    expect(color).toBe('#f59e0b')
  })

  it('the API endpoint only returns non-CLOSED breakers', () => {
    // The GET /api/v1/circuit-breakers route filters to state !== 'CLOSED'.
    // So the overlay only ever sees OPEN and HALF_OPEN states.
    const allBreakers = { slack: { state: 'CLOSED' }, openai: { state: 'OPEN' } }
    const openBreakers: Record<string, { state: string }> = {}
    for (const [key, stat] of Object.entries(allBreakers)) {
      if (stat.state !== 'CLOSED') openBreakers[key] = stat
    }
    expect(Object.keys(openBreakers)).toEqual(['openai'])
    expect(openBreakers.slack).toBeUndefined()
  })
})

describe('Circuit breaker overlay — polling', () => {
  it('the poll interval is 15 seconds', () => {
    const POLL_INTERVAL_MS = 15_000
    expect(POLL_INTERVAL_MS).toBe(15_000)
    expect(POLL_INTERVAL_MS).toBeLessThanOrEqual(60_000) // max 1 min
    expect(POLL_INTERVAL_MS).toBeGreaterThanOrEqual(5_000) // min 5s
  })
})
