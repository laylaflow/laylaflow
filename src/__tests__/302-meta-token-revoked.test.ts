import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isMetaTokenRevoked, META_RECONNECT_MESSAGE } from '@/services/meta-oauth'

describe('Meta revoked-token detection', () => {
  test('recognises Meta token failures by provider code, status or message', () => {
    expect(isMetaTokenRevoked(400, 'x', 190)).toBe(true)
    expect(isMetaTokenRevoked(400, 'x', '102')).toBe(true)
    expect(isMetaTokenRevoked(401, 'anything')).toBe(true)
    expect(isMetaTokenRevoked(400, 'Error validating access token: Session has expired on Friday')).toBe(true)
    expect(isMetaTokenRevoked(400, 'The user has not authorized application 123')).toBe(true)
  })
  test('does not treat ordinary failures as a revoked connection', () => {
    expect(isMetaTokenRevoked(400, '(#100) Invalid parameter')).toBe(false)
    expect(isMetaTokenRevoked(500, 'Service unavailable')).toBe(false)
    expect(isMetaTokenRevoked(429, 'Too many calls')).toBe(false)
    expect(isMetaTokenRevoked(400, undefined)).toBe(false)
  })
  test('actions and the Lead Ads poller flag the connection for reconnect', () => {
    const manager = readFileSync('src/services/integration-manager.ts', 'utf8')
    expect(manager).toContain('isMetaTokenRevoked(result.status, result.error)')
    expect(manager).toContain("code: 'OAUTH_REAUTH_REQUIRED'")
    const poller = readFileSync('src/services/event-trigger-poller.ts', 'utf8')
    expect(poller).toContain('isMetaOAuthKey(trigger.integration)')
    expect(META_RECONNECT_MESSAGE).toContain('Reconnect')
  })
})
