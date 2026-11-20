/**
 * Shared constant-time compare + connector probe diagnostics (AUDIT fixes).
 *
 * - lib/crypto.ts constantTimeEquals: one implementation replaces the six
 *   hand-rolled variants; equal/different/mixed-length inputs compare in
 *   constant time and can never throw.
 * - connectors/probe-diagnostics.ts: the sink connector testConnection
 *   failures record into, consumed by the registry so the credential UI
 *   shows a real failure reason instead of "Connection test failed".
 */

import { describe, it, expect } from 'bun:test'
import { constantTimeEquals } from '@/lib/crypto'
import { recordProbeFailure, takeProbeFailure, clearProbeFailure } from '@/services/connectors/probe-diagnostics'
import { testConnection } from '@/services/connectors/registry'

describe('constantTimeEquals', () => {
  it('matches equal strings and rejects different ones', () => {
    expect(constantTimeEquals('abc123', 'abc123')).toBe(true)
    expect(constantTimeEquals('abc123', 'abc124')).toBe(false)
    expect(constantTimeEquals('', '')).toBe(true)
  })

  it('never throws on length mismatch (raw timingSafeEqual did)', () => {
    expect(constantTimeEquals('short', 'a-much-longer-value')).toBe(false)
    expect(constantTimeEquals('', 'x')).toBe(false)
  })

  it('accepts Buffers and mixed input types', () => {
    expect(constantTimeEquals(Buffer.from('secret'), Buffer.from('secret'))).toBe(true)
    expect(constantTimeEquals(Buffer.from('secret'), 'secret')).toBe(true)
    expect(constantTimeEquals('secret', Buffer.from('other'))).toBe(false)
  })

  it('distinguishes hex/base64 representations as strings', () => {
    expect(constantTimeEquals('aabbcc', 'aabbcc')).toBe(true)
    expect(constantTimeEquals('aabbcc', 'aabbcd')).toBe(false)
  })
})

describe('connector probe diagnostics', () => {
  it('records, consumes (clearing on read) and clears failures', () => {
    clearProbeFailure('probe_test_integration')
    expect(takeProbeFailure('probe_test_integration')).toBeUndefined()

    recordProbeFailure('probe_test_integration', new Error('HTTP 401 from provider'))
    expect(takeProbeFailure('probe_test_integration')).toBe('HTTP 401 from provider')
    expect(takeProbeFailure('probe_test_integration')).toBeUndefined()

    recordProbeFailure('probe_test_integration', 'plain string failure')
    expect(takeProbeFailure('probe_test_integration')).toBe('plain string failure')

    recordProbeFailure('probe_test_integration', undefined)
    expect(takeProbeFailure('probe_test_integration')).toBe('Connection test failed')
  })

  it('registry.testConnection reports a reason for unknown integrations', async () => {
    const result = await testConnection('no_such_integration_xyz', {
      auth: { type: 'api_key' },
      env: {},
    })
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('no_such_integration_xyz')
  })
})
