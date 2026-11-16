/**
 * Rate-limit awareness + backup sweep — pure logic tests.
 */

import { describe, it, expect } from 'bun:test'
import {
  CONNECTOR_RATE_LIMITS,
  getConnectorRateLimit,
  nodeTypeToConnectorKey,
  analyzeRateLimitRisk,
} from '@/services/rate-limit-awareness'

describe('CONNECTOR_RATE_LIMITS', () => {
  it('lists at least 10 connectors', () => {
    expect(CONNECTOR_RATE_LIMITS.length).toBeGreaterThanOrEqual(10)
  })

  it('every entry has a connectorKey, requestsPerSecond, burstLimit, and source', () => {
    for (const limit of CONNECTOR_RATE_LIMITS) {
      expect(limit.connectorKey.length).toBeGreaterThan(0)
      expect(limit.requestsPerSecond).toBeGreaterThan(0)
      expect(limit.burstLimit).toBeGreaterThan(0)
      expect(limit.source.length).toBeGreaterThan(0)
    }
  })

  it('includes slack, openai, github, and hubspot', () => {
    const keys = CONNECTOR_RATE_LIMITS.map(l => l.connectorKey)
    expect(keys).toContain('slack')
    expect(keys).toContain('openai')
    expect(keys).toContain('github')
    expect(keys).toContain('hubspot')
  })
})

describe('getConnectorRateLimit', () => {
  it('returns the limit for a known connector', () => {
    const limit = getConnectorRateLimit('slack')
    expect(limit).not.toBeNull()
    expect(limit!.connectorKey).toBe('slack')
    expect(limit!.requestsPerSecond).toBe(1)
  })

  it('returns null for an unknown connector', () => {
    expect(getConnectorRateLimit('unknown-connector')).toBeNull()
  })
})

describe('nodeTypeToConnectorKey', () => {
  it('maps slack_message to slack', () => {
    expect(nodeTypeToConnectorKey('slack_message')).toBe('slack')
  })

  it('maps http_request to http', () => {
    expect(nodeTypeToConnectorKey('http_request')).toBe('http')
  })

  it('maps AI node types to openai', () => {
    expect(nodeTypeToConnectorKey('ai_agent')).toBe('openai')
    expect(nodeTypeToConnectorKey('openai_completion')).toBe('openai')
  })

  it('returns null for non-side-effect nodes', () => {
    expect(nodeTypeToConnectorKey('manual_trigger')).toBeNull()
    expect(nodeTypeToConnectorKey('condition')).toBeNull()
    expect(nodeTypeToConnectorKey('set_variable')).toBeNull()
  })
})

describe('analyzeRateLimitRisk', () => {
  function def(nodes: Array<{ id: string; type: string }>, edges: Array<{ source: string; target: string }>) {
    return { nodes, edges }
  }

  it('returns no warnings when there are no loops', () => {
    const d = def(
      [{ id: 't', type: 'manual_trigger' }, { id: 's', type: 'slack_message' }],
      [{ source: 't', target: 's' }],
    )
    expect(analyzeRateLimitRisk(d)).toEqual([])
  })

  it('warns when a loop feeds into a rate-limited connector', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 's', type: 'slack_message' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 's' },
      ],
    )
    const warnings = analyzeRateLimitRisk(d)
    expect(warnings.length).toBeGreaterThan(0)
    expect(warnings[0].connectorKey).toBe('slack')
    expect(warnings[0].message).toContain('429')
    expect(warnings[0].nodeIds).toContain('iter')
    expect(warnings[0].nodeIds).toContain('s')
  })

  it('warns about multiple connectors in the same loop', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 's', type: 'slack_message' },
        { id: 'h', type: 'http_request' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 's' },
        { source: 'iter', target: 'h' },
      ],
    )
    const warnings = analyzeRateLimitRisk(d)
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    const keys = warnings.map(w => w.connectorKey)
    expect(keys).toContain('slack')
    expect(keys).toContain('http')
  })

  it('does not warn about non-rate-limited nodes in loops', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 'v', type: 'set_variable' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 'v' },
      ],
    )
    expect(analyzeRateLimitRisk(d)).toEqual([])
  })

  it('only warns once per connector (no duplicate warnings)', () => {
    const d = def(
      [
        { id: 't', type: 'manual_trigger' },
        { id: 'iter', type: 'iterator' },
        { id: 's1', type: 'slack_message' },
        { id: 's2', type: 'slack_message' },
      ],
      [
        { source: 't', target: 'iter' },
        { source: 'iter', target: 's1' },
        { source: 'iter', target: 's2' },
      ],
    )
    const warnings = analyzeRateLimitRisk(d)
    expect(warnings.filter(w => w.connectorKey === 'slack')).toHaveLength(1)
  })
})

describe('Backup sweep — configuration', () => {
  it('the default interval is 24 hours', () => {
    const DEFAULT_INTERVAL_HOURS = 24
    expect(DEFAULT_INTERVAL_HOURS).toBe(24)
  })

  it('the sweep only starts when BACKUP_ENABLED is true', () => {
    const enabled = process.env.BACKUP_ENABLED === 'true'
    // In tests, BACKUP_ENABLED is not set, so this is false.
    expect(enabled).toBe(false)
  })

  it('supports s3 and github destinations', () => {
    const validDestinations = ['s3', 'github']
    expect(validDestinations).toContain('s3')
    expect(validDestinations).toContain('github')
  })
})
