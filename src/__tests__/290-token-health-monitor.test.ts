import { describe, expect, test } from 'bun:test'
import { buildTokenHealthAlert, isManualReauthIntegration, parseCredentialExpiry } from '@/services/token-health-monitor'

describe('proactive OAuth token health', () => {
  test('parses expiry values stored as milliseconds, seconds, and ISO timestamps', () => {
    const milliseconds = 1_800_000_000_000
    expect(parseCredentialExpiry(milliseconds)).toBe(milliseconds)
    expect(parseCredentialExpiry(milliseconds / 1000)).toBe(milliseconds)
    expect(parseCredentialExpiry(new Date(milliseconds).toISOString())).toBe(milliseconds)
    expect(parseCredentialExpiry('not-a-date')).toBeNull()
  })

  test('uses manual reconnect for Meta and LinkedIn, while refreshable providers remain eligible', () => {
    expect(isManualReauthIntegration('facebook_pages')).toBe(true)
    expect(isManualReauthIntegration('instagram')).toBe(true)
    expect(isManualReauthIntegration('linkedin')).toBe(true)
    expect(isManualReauthIntegration('google')).toBe(false)
    expect(isManualReauthIntegration('x')).toBe(false)
  })

  test('builds actionable 7-day and 24-hour alerts with a reconnect deep link', () => {
    const alert = buildTokenHealthAlert({
      integrationName: 'LinkedIn',
      credentialName: 'LaylaFlow Company Page',
      threshold: '24h',
      expiresAt: '2026-12-01T10:00:00.000Z',
      reconnectUrl: 'https://laylaflow.com/app?reconnectCredentialId=cred-1',
    })
    expect(alert.subject).toContain('24 hours')
    expect(alert.text).toContain('reconnectCredentialId=cred-1')
    expect(alert.html).toContain('Reconnect account')
  })
})
