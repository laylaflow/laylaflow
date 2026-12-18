// Pure helpers for the optional form passcode. No database or request access here.
//
// - Passcodes are hashed with scrypt and a random 16-byte salt, and checked in constant time.
// - An unlock is a signed token bound to one webhook, a 24-hour expiry, and a digest of the stored hash.
//   Rotating or replacing the passcode changes the digest, so every earlier unlock stops working.

import crypto from 'crypto'

export const FORM_UNLOCK_TTL_MS = 24 * 60 * 60 * 1000
export const FORM_PASSCODE_MIN_LENGTH = 8
export const FORM_PASSCODE_MAX_LENGTH = 128

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 } as const

export interface StoredPasscode { salt: string; hash: string }

/** Returns an error message for an unacceptable passcode, or null when it is acceptable. */
export function passcodeProblem(passcode: unknown): string | null {
  if (typeof passcode !== 'string') return 'Passcode must be text'
  if (passcode.length < FORM_PASSCODE_MIN_LENGTH) return `Passcode must be at least ${FORM_PASSCODE_MIN_LENGTH} characters`
  if (passcode.length > FORM_PASSCODE_MAX_LENGTH) return `Passcode must be at most ${FORM_PASSCODE_MAX_LENGTH} characters`
  return null
}

function deriveHash(passcode: string, salt: string): string {
  const key = crypto.scryptSync(passcode.normalize('NFKC'), Buffer.from(salt, 'hex'), SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024,
  })
  return key.toString('hex')
}

export function hashFormPasscode(passcode: string): StoredPasscode {
  const salt = crypto.randomBytes(16).toString('hex')
  return { salt, hash: deriveHash(passcode, salt) }
}

export function verifyFormPasscode(passcode: string, stored: StoredPasscode): boolean {
  if (!/^[0-9a-f]{32}$/.test(stored.salt) || !/^[0-9a-f]{64}$/.test(stored.hash)) return false
  const candidate = Buffer.from(deriveHash(passcode, stored.salt), 'hex')
  const expected = Buffer.from(stored.hash, 'hex')
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected)
}

/** A digest of the current stored passcode. Any rotation or replacement changes it. */
export function passcodeStateDigest(stored: StoredPasscode): string {
  return crypto.createHash('sha256').update(`${stored.salt}:${stored.hash}`).digest('hex')
}

/** Cookie name for one form. It is per form, and derived from the form path so the path never appears raw. */
export function formUnlockCookieName(path: string): string {
  return `lf_form_${crypto.createHash('sha256').update(path).digest('hex').slice(0, 24)}`
}

/**
 * True when the browser reached the app over HTTPS, directly or through a proxy that sets x-forwarded-proto.
 * Used only to choose cookie attributes; a wrong answer can at worst make the cookie unusable, never unlock a form.
 */
export function isSecureTransport(protocol: string, forwardedProto: string | null): boolean {
  if (protocol === 'https:') return true
  return (forwardedProto || '').split(',')[0]?.trim().toLowerCase() === 'https'
}

/**
 * Attributes for the unlock cookie. SameSite=None lets a passcode-protected form embedded in an iframe on another
 * site keep its unlock, but browsers accept SameSite=None only together with Secure. Plain-HTTP local development
 * cannot set it, so it falls back to Lax there.
 */
export function formUnlockCookieOptions(secureTransport: boolean) {
  return {
    httpOnly: true,
    secure: secureTransport,
    sameSite: secureTransport ? 'none' as const : 'lax' as const,
    path: '/',
    maxAge: Math.floor(FORM_UNLOCK_TTL_MS / 1000),
  }
}

/** Signing key derived from the server's credential key with a fixed label. The raw key is never used directly. */
export function deriveUnlockSigningKey(credentialKeyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(credentialKeyHex)) throw new Error('Form unlock signing key is not configured')
  return crypto.createHmac('sha256', Buffer.from(credentialKeyHex, 'hex')).update('form-passcode-unlock').digest()
}

function signature(key: Buffer, webhookId: string, expiresAt: number, stateDigest: string): string {
  return crypto.createHmac('sha256', key).update(`${webhookId}|${expiresAt}|${stateDigest}`).digest('hex')
}

export function signFormUnlock(key: Buffer, webhookId: string, stored: StoredPasscode, now: number): string {
  const expiresAt = now + FORM_UNLOCK_TTL_MS
  return `${expiresAt}.${signature(key, webhookId, expiresAt, passcodeStateDigest(stored))}`
}

/** True only for an unexpired token, for this webhook, against the passcode as it is stored now. */
export function verifyFormUnlock(key: Buffer, token: string | undefined, webhookId: string, stored: StoredPasscode, now: number): boolean {
  if (!token) return false
  const [expiryPart, sig] = token.split('.')
  if (!expiryPart || !sig || !/^\d{1,15}$/.test(expiryPart) || !/^[0-9a-f]{64}$/.test(sig)) return false
  const expiresAt = Number(expiryPart)
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + FORM_UNLOCK_TTL_MS) return false
  const expected = Buffer.from(signature(key, webhookId, expiresAt, passcodeStateDigest(stored)), 'hex')
  const actual = Buffer.from(sig, 'hex')
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}
