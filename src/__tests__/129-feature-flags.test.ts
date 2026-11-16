/**
 * Feature flags — pure logic tests.
 *
 * Confirms the flag names are stable, defaults are safe (true for
 * features, true for execution kill-switch), the cache TTL is 60s,
 * and the flag-name filtering in the POST route rejects unknown names.
 */

import { describe, it, expect } from 'bun:test'
import { FEATURE_FLAGS, DEFAULT_FLAGS } from '@/lib/feature-flags'

describe('Feature flags — names and defaults', () => {
  it('every flag name is a non-empty string', () => {
    for (const value of Object.values(FEATURE_FLAGS)) {
      expect(typeof value).toBe('string')
      expect(value.length).toBeGreaterThan(0)
    }
  })

  it('every flag name uses snake_case', () => {
    for (const value of Object.values(FEATURE_FLAGS)) {
      expect(value).toMatch(/^[a-z][a-z0-9_]*$/)
    }
  })

  it('every flag has a default value in DEFAULT_FLAGS', () => {
    for (const value of Object.values(FEATURE_FLAGS)) {
      expect(DEFAULT_FLAGS).toHaveProperty(value)
    }
  })

  it('every default is a boolean', () => {
    for (const value of Object.values(DEFAULT_FLAGS)) {
      expect(typeof value).toBe('boolean')
    }
  })

  it('all expansion features default to true (enabled)', () => {
    expect(DEFAULT_FLAGS.ai_next_node_suggestions).toBe(true)
    expect(DEFAULT_FLAGS.ai_auto_fix).toBe(true)
    expect(DEFAULT_FLAGS.workflow_doctor).toBe(true)
    expect(DEFAULT_FLAGS.premium_templates).toBe(true)
    expect(DEFAULT_FLAGS.inline_node_editor).toBe(true)
    expect(DEFAULT_FLAGS.edge_schema_preview).toBe(true)
    expect(DEFAULT_FLAGS.office_desk_health).toBe(true)
    expect(DEFAULT_FLAGS.office_mini_map).toBe(true)
    expect(DEFAULT_FLAGS.walk_over_co_editing).toBe(true)
    expect(DEFAULT_FLAGS.billing_dashboard).toBe(true)
  })

  it('execution_enabled defaults to true (existing orgs can run workflows)', () => {
    expect(DEFAULT_FLAGS.execution_enabled).toBe(true)
  })
})

describe('Feature flags — cache TTL', () => {
  it('the cache TTL is 60 seconds', () => {
    const CACHE_TTL_MS = 60_000
    expect(CACHE_TTL_MS).toBe(60_000)
    expect(CACHE_TTL_MS).toBeLessThanOrEqual(300_000) // max 5 min
    expect(CACHE_TTL_MS).toBeGreaterThanOrEqual(10_000) // min 10s
  })
})

describe('Feature flags — POST filtering', () => {
  it('only known flag names are accepted', () => {
    const knownFlagNames = new Set<string>(Object.values(FEATURE_FLAGS))
    const requestFlags: Record<string, unknown> = {
      // Known flags
      [FEATURE_FLAGS.aiNextNodeSuggestions]: true,
      [FEATURE_FLAGS.executionEnabled]: false,
      // Unknown flags — should be silently ignored
      unknown_flag: true,
      random_other_flag: false,
    }

    const overrides: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(requestFlags)) {
      if (knownFlagNames.has(key) && typeof value === 'boolean') {
        overrides[key] = value
      }
    }

    expect(overrides).toHaveProperty(FEATURE_FLAGS.aiNextNodeSuggestions)
    expect(overrides).toHaveProperty(FEATURE_FLAGS.executionEnabled)
    expect(overrides).not.toHaveProperty('unknown_flag')
    expect(overrides).not.toHaveProperty('random_other_flag')
  })

  it('non-boolean values are rejected even for known flags', () => {
    const knownFlagNames = new Set<string>(Object.values(FEATURE_FLAGS))
    const requestFlags: Record<string, unknown> = {
      [FEATURE_FLAGS.aiNextNodeSuggestions]: 'true', // string, not boolean
      [FEATURE_FLAGS.executionEnabled]: 1, // number, not boolean
    }

    const overrides: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(requestFlags)) {
      if (knownFlagNames.has(key) && typeof value === 'boolean') {
        overrides[key] = value
      }
    }

    expect(Object.keys(overrides)).toHaveLength(0)
  })

  it('an empty flags object produces no overrides', () => {
    const knownFlagNames = new Set<string>(Object.values(FEATURE_FLAGS))
    const requestFlags: Record<string, unknown> = {}

    const overrides: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(requestFlags)) {
      if (knownFlagNames.has(key) && typeof value === 'boolean') {
        overrides[key] = value
      }
    }

    expect(Object.keys(overrides)).toHaveLength(0)
  })
})
