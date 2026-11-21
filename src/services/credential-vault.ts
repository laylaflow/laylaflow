import crypto from 'crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16
const ENVELOPE_VERSION = 'v1'
const KEY_ID_LENGTH = 8

/**
 * AES-GCM additional authenticated data. When a `context` is supplied it MUST be
 * identical at encrypt and decrypt time (GCM verification fails otherwise), which
 * cryptographically binds the ciphertext to that context. By default a constant
 * string is used so no caller has to thread an identity through; row-binding
 * (e.g. `credential:<id>` at both the encrypt and the decrypt site) is available
 * for future use once callers can supply the same identity on both sides — today
 * decryptCredentialAsync receives only the stored ciphertext, not the credential id.
 */
const DEFAULT_AAD = 'flowpilot:aes-256-gcm:v1'

function currentKeyHex(): string {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!keyHex || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY must be a 32-byte hex string (64 chars)')
  }
  return keyHex
}

/** Short stable identifier for a key: first 8 hex chars of sha256 of the key's hex string. */
function keyIdForKeyHex(keyHex: string): string {
  return crypto.createHash('sha256').update(keyHex).digest('hex').slice(0, KEY_ID_LENGTH)
}

/**
 * Decrypt-only key ring: CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS holds the keys that
 * were rotated out (comma- or semicolon-separated 32-byte hex values). Unset or
 * empty is fine; malformed entries are skipped — they can never match a valid key id.
 */
function previousKeyHexes(): string[] {
  return (process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS || '')
    .split(/[,;]/)
    .map((entry) => entry.trim())
    .filter((entry) => /^[0-9a-fA-F]{64}$/.test(entry))
}

/** Resolve a keyId from the versioned envelope to a key, or null when unknown (fail closed). */
function keyForKeyId(keyId: string): Buffer | null {
  for (const keyHex of [currentKeyHex(), ...previousKeyHexes()]) {
    if (keyIdForKeyHex(keyHex) === keyId) return Buffer.from(keyHex, 'hex')
  }
  return null
}

function openEnvelope(key: Buffer, ivHex: string, authTagHex: string, encryptedHex: string, aad: string | undefined): string {
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  // A truncated tag would let GCM accept a short, forgeable authentication tag; reject it explicitly.
  if (iv.length !== IV_LENGTH) throw new Error('Invalid IV length')
  if (authTag.length !== AUTH_TAG_LENGTH) throw new Error('Invalid auth tag length')
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, 'utf8'))
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return decrypted
}

/**
 * Encrypt credential data with the current key. Returns the versioned envelope
 * `v1:<keyId>:<iv>:<authTag>:<ciphertext>` (all hex), where keyId is the first 8
 * hex chars of sha256 of the key's hex string. The same value encrypted twice
 * produces different ciphertext (random IV). The optional `context` becomes the
 * AES-GCM AAD and must be supplied unchanged at decrypt time (see DEFAULT_AAD).
 */
export function encryptCredential(data: Record<string, unknown>, context?: string): string {
  const keyHex = currentKeyHex()
  const key = Buffer.from(keyHex, 'hex')
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  cipher.setAAD(Buffer.from(context ?? DEFAULT_AAD, 'utf8'))
  let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return `${ENVELOPE_VERSION}:${keyIdForKeyHex(keyHex)}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`
}

/**
 * Decrypt credential data. Versioned envelopes (`v1:<keyId>:...`) select the key
 * from the key ring — the current CREDENTIAL_ENCRYPTION_KEY, then the decrypt-only
 * CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS — so credentials written with a rotated-out
 * key keep working during rotation. An unknown keyId throws (fail closed). Legacy
 * `iv:authTag:ciphertext` payloads decrypt with the current key exactly as before.
 */
export async function decryptCredentialAsync(encryptedData: string, context?: string): Promise<Record<string, unknown>> {
  const parts = encryptedData.split(':')
  if (parts.length === 5 && parts[0] === ENVELOPE_VERSION) {
    const [, keyId, ivHex, authTagHex, encrypted] = parts
    if (!/^[0-9a-f]{8}$/.test(keyId)) throw new Error(`Unknown encryption key id: ${keyId}`)
    const key = keyForKeyId(keyId)
    if (!key) {
      throw new Error(`Unknown encryption key id: ${keyId} — was the key rotated without adding the old key to CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS?`)
    }
    return JSON.parse(openEnvelope(key, ivHex, authTagHex, encrypted, context ?? DEFAULT_AAD))
  }
  if (parts.length === 3) {
    // Legacy envelope written before key rotation: decrypt with the current key, no AAD.
    const [ivHex, authTagHex, encrypted] = parts
    return JSON.parse(openEnvelope(Buffer.from(currentKeyHex(), 'hex'), ivHex, authTagHex, encrypted, undefined))
  }
  throw new Error('Invalid encrypted data format')
}

export function isTokenExpiringSoon(expiresAt: string | number | null, bufferSeconds = 300): boolean {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return true
  const expiresMs = typeof expiresAt === 'string' ? new Date(expiresAt).getTime() : expiresAt
  if (!Number.isFinite(expiresMs)) return true
  return Date.now() > expiresMs - bufferSeconds * 1000
}

export function generateKey(): string {
  return crypto.randomBytes(32).toString('hex')
}
