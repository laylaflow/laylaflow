import { describe, expect, test } from 'bun:test'
import {
  deriveUnlockSigningKey, FORM_UNLOCK_TTL_MS, formUnlockCookieName, hashFormPasscode, passcodeProblem,
  signFormUnlock, verifyFormPasscode, verifyFormUnlock,
} from '@/lib/form-passcode'

const KEY = deriveUnlockSigningKey('a'.repeat(64))
const NOW = 1_800_000_000_000

describe('form passcode hashing', () => {
  test('a stored hash verifies only the exact passcode', () => {
    const stored = hashFormPasscode('correct horse')
    expect(verifyFormPasscode('correct horse', stored)).toBe(true)
    expect(verifyFormPasscode('correct horsE', stored)).toBe(false)
    expect(verifyFormPasscode('', stored)).toBe(false)
  })

  test('the same passcode gets a different salt and hash each time, and the hash never equals the passcode', () => {
    const a = hashFormPasscode('same passcode')
    const b = hashFormPasscode('same passcode')
    expect(a.salt).not.toBe(b.salt)
    expect(a.hash).not.toBe(b.hash)
    expect(a.hash).not.toContain('same passcode')
  })

  test('malformed stored values never verify', () => {
    expect(verifyFormPasscode('anything', { salt: 'zz', hash: 'zz' })).toBe(false)
  })

  test('passcode length rules', () => {
    expect(passcodeProblem('short')).toContain('at least 8')
    expect(passcodeProblem('x'.repeat(129))).toContain('at most 128')
    expect(passcodeProblem(12345678)).toBe('Passcode must be text')
    expect(passcodeProblem('long enough')).toBeNull()
  })
})

describe('form unlock token', () => {
  const stored = hashFormPasscode('client passcode')

  test('a fresh token unlocks only the same webhook while it is unexpired', () => {
    const token = signFormUnlock(KEY, 'wh-1', stored, NOW)
    expect(verifyFormUnlock(KEY, token, 'wh-1', stored, NOW)).toBe(true)
    expect(verifyFormUnlock(KEY, token, 'wh-1', stored, NOW + FORM_UNLOCK_TTL_MS - 1)).toBe(true)
    expect(verifyFormUnlock(KEY, token, 'wh-2', stored, NOW)).toBe(false)
  })

  test('the token expires after 24 hours', () => {
    const token = signFormUnlock(KEY, 'wh-1', stored, NOW)
    expect(verifyFormUnlock(KEY, token, 'wh-1', stored, NOW + FORM_UNLOCK_TTL_MS)).toBe(false)
  })

  test('rotating the passcode invalidates every earlier token', () => {
    const token = signFormUnlock(KEY, 'wh-1', stored, NOW)
    const rotated = hashFormPasscode('a new passcode')
    expect(verifyFormUnlock(KEY, token, 'wh-1', rotated, NOW)).toBe(false)
  })

  test('a tampered expiry or signature is rejected', () => {
    const token = signFormUnlock(KEY, 'wh-1', stored, NOW)
    const [expiry, sig] = token.split('.')
    expect(verifyFormUnlock(KEY, `${Number(expiry) + 1000}.${sig}`, 'wh-1', stored, NOW)).toBe(false)
    expect(verifyFormUnlock(KEY, `${expiry}.${'0'.repeat(64)}`, 'wh-1', stored, NOW)).toBe(false)
    expect(verifyFormUnlock(KEY, 'not-a-token', 'wh-1', stored, NOW)).toBe(false)
    expect(verifyFormUnlock(KEY, undefined, 'wh-1', stored, NOW)).toBe(false)
  })

  test('a token from a different signing key is rejected', () => {
    const other = deriveUnlockSigningKey('b'.repeat(64))
    const token = signFormUnlock(other, 'wh-1', stored, NOW)
    expect(verifyFormUnlock(KEY, token, 'wh-1', stored, NOW)).toBe(false)
  })

  test('the signing key must be a 64-character hex key', () => {
    expect(() => deriveUnlockSigningKey('short')).toThrow('not configured')
  })

  test('cookie names are per form and do not expose the path', () => {
    expect(formUnlockCookieName('client-intake')).toMatch(/^lf_form_[0-9a-f]{24}$/)
    expect(formUnlockCookieName('client-intake')).not.toBe(formUnlockCookieName('other-form'))
    expect(formUnlockCookieName('client-intake')).not.toContain('client-intake')
  })
})
