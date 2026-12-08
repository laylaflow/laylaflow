import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { LIVE_VERIFIED, isLiveVerified, isValidVerification, liveVerificationFor, type LiveVerification } from '@/services/connector-live-verification'
import { list } from '@/services/connector-sdk'

const good: LiveVerification = { verifiedOn: '2026-12-08', operations: ['send_message'], evidence: 'docs/LIVE_TRIAL.md#slack' }

describe('live verification registry', () => {
  test('nothing is claimed verified without an entry', () => {
    expect(isLiveVerified('slack', {})).toBe(false)
    expect(isLiveVerified('toString', {})).toBe(false)
    expect(isLiveVerified('__proto__', {})).toBe(false)
  })
  test('a complete entry counts', () => {
    expect(isLiveVerified('slack', { slack: good })).toBe(true)
    expect(liveVerificationFor('slack', { slack: good })?.operations).toEqual(['send_message'])
  })
  test('an entry with a bad date, no operations or no evidence does not count', () => {
    expect(isValidVerification({ ...good, verifiedOn: 'yesterday' })).toBe(false)
    expect(isValidVerification({ ...good, verifiedOn: '2026-13-45' })).toBe(false)
    expect(isValidVerification({ ...good, operations: [] })).toBe(false)
    expect(isValidVerification({ ...good, evidence: '   ' })).toBe(false)
    expect(isValidVerification(undefined)).toBe(false)
  })
  test('every recorded entry names a real app, real operations, and evidence that exists in the repo', () => {
    const apps = new Map(list().map(m => [m.key, m]))
    for (const [key, entry] of Object.entries(LIVE_VERIFIED)) {
      expect(isValidVerification(entry)).toBe(true)
      const manifest = apps.get(key)
      expect(manifest).toBeDefined()
      for (const op of entry.operations) expect(manifest!.operations.some(o => o.key === op)).toBe(true)
      const file = entry.evidence.split('#')[0]
      expect(fs.existsSync(file)).toBe(true)
    }
  })
})

describe('catalogue and screens', () => {
  test('the API catalogue marks every app, and only recorded apps as live verified', () => {
    const apps = list()
    expect(apps.length).toBeGreaterThan(100)
    for (const app of apps) {
      expect(typeof app.liveVerified).toBe('boolean')
      expect(app.liveVerified).toBe(isLiveVerified(app.key))
      if (!app.liveVerified) expect(app.liveVerifiedOperations).toEqual([])
    }
  })
  test('the connector matrix states how many apps were verified against the real provider', () => {
    const matrix = fs.readFileSync('docs/CONNECTOR_MATRIX.md', 'utf8')
    const verified = Object.keys(LIVE_VERIFIED).filter(k => isLiveVerified(k)).length
    expect(matrix).toContain(`Verified against the real provider: **${verified} of ${list().filter(m => m.key !== 'gemini').length}**`)
    expect(matrix).toContain('| Live verified |')
  })
  test('the page shows the notice and a status for every app, and a green badge only when verified', () => {
    const page = fs.readFileSync('src/components/integrations/integrations-page.tsx', 'utf8')
    expect(page).toContain('live-verification-notice')
    expect(page).toContain('apps have been tested against the real service')
    expect(page).toContain('Not tested live')
    expect(page).toContain('integration.liveVerified')
  })
})
