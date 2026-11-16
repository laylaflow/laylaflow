/**
 * Data encryption service — generalized AES-256-GCM encryption for
 * sensitive JSONB fields at rest.
 *
 * The service uses the same CREDENTIAL_ENCRYPTION_KEY env var (or a
 * separate DATA_ENCRYPTION_KEY if set) — a 32-byte hex string.
 *
 * Envelope format (versioned, rotation-ready):
 *   v1:<keyId>:<iv>:<authTag>:<ciphertext>   (all hex)
 * where keyId is the first 8 hex chars of sha256 of the key's hex string.
 * Encryption ALWAYS writes the versioned envelope with the current key.
 * Decryption accepts the versioned envelope (key selected from the key ring
 * by keyId) and the legacy `iv:authTag:ciphertext` format (current key, no
 * AAD), so values written before key rotation keep decrypting.
 *
 * Key rotation: set a NEW CREDENTIAL_ENCRYPTION_KEY and move the old key into
 * CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS (comma- or semicolon-separated hex keys,
 * decrypt-only). Re-encrypt stored values via the existing refresh flows, then
 * remove the old key. An unknown keyId fails closed.
 *
 * Usage pattern (for new code that opts into encryption):
 *   const encrypted = encryptJson(data)
 *   // store `encrypted` in the DB column
 *   // ...
 *   const decrypted = decryptJson(encrypted)
 */

import crypto from 'node:crypto'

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
 * for future use once callers can supply the same identity on both sides.
 */
const DEFAULT_AAD = 'flowpilot:aes-256-gcm:v1'

function currentKeyHex(): string {
  const keyHex = process.env.DATA_ENCRYPTION_KEY || process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!keyHex || keyHex.length !== 64) {
    throw new Error('DATA_ENCRYPTION_KEY (or CREDENTIAL_ENCRYPTION_KEY) must be a 32-byte hex string (64 chars)')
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
  if (iv.length !== IV_LENGTH) {
    throw new Error('Invalid IV length')
  }
  if (authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error('Invalid auth tag length')
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, 'utf8'))
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return decrypted
}

/**
 * Encrypt any JSON-serializable value. Returns the versioned envelope
 * `v1:<keyId>:<iv>:<authTag>:<ciphertext>` (hex), encrypted with the current
 * key. The same value encrypted twice produces different ciphertext (random IV).
 * The optional `context` becomes the AES-GCM AAD and must be supplied unchanged
 * at decrypt time (see DEFAULT_AAD).
 */
export function encryptJson(data: unknown, context?: string): string {
  const keyHex = currentKeyHex()
  const key = Buffer.from(keyHex, 'hex')
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  cipher.setAAD(Buffer.from(context ?? DEFAULT_AAD, 'utf8'))
  const json = JSON.stringify(data)
  let encrypted = cipher.update(json, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return `${ENVELOPE_VERSION}:${keyIdForKeyHex(keyHex)}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`
}

/**
 * Decrypt a value encrypted by encryptJson. Returns the original JSON-parsed
 * value. Versioned envelopes select the key from the key ring by keyId
 * (current key, then CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS); an unknown keyId
 * throws (fail closed). Legacy `iv:authTag:ciphertext` values decrypt with the
 * current key exactly as before. Throws if the ciphertext is tampered with (GCM
 * auth tag verification fails) or the AAD context differs from the encrypt side.
 */
export function decryptJson(encryptedData: string, context?: string): unknown {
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
  throw new Error('Invalid encrypted data format (expected v1:keyId:iv:authTag:ciphertext or iv:authTag:ciphertext)')
}

/**
 * Decrypt asynchronously (for use in async contexts). Same as
 * decryptJson but returns a Promise.
 */
export async function decryptJsonAsync(encryptedData: string): Promise<unknown> {
  return decryptJson(encryptedData)
}

/**
 * Check whether a string looks like an encrypted value (the versioned
 * `v1:keyId:iv:authTag:ciphertext` envelope or the legacy
 * `iv:authTag:ciphertext` format). Used to detect whether a column contains
 * encrypted or plaintext data — important during the gradual migration.
 */
export function isEncrypted(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const parts = value.split(':')
  if (parts.length === 5) {
    return parts[0] === ENVELOPE_VERSION
      && /^[0-9a-f]{8}$/.test(parts[1])
      && parts[2].length === 24 && /^[0-9a-f]+$/.test(parts[2])
      && parts[3].length === 32 && /^[0-9a-f]+$/.test(parts[3])
      && /^[0-9a-f]+$/.test(parts[4])
  }
  // IV is 12 bytes = 24 hex chars; auth tag is 16 bytes = 32 hex chars.
  if (parts.length !== 3) return false
  return parts[0].length === 24 && parts[1].length === 32 && /^[0-9a-f]+$/.test(parts[0]) && /^[0-9a-f]+$/.test(parts[1])
}

/**
 * Data classification — which tables and columns contain sensitive
 * data that should be encrypted at rest. Used by the encryption
 * status endpoint and by future code that decides which columns to
 * encrypt.
 */
export interface SensitiveColumn {
  table: string
  column: string
  /** Why this column is sensitive. */
  reason: string
  /** Whether the column is currently encrypted (false = plaintext). */
  currentlyEncrypted: boolean
}

export const SENSITIVE_COLUMNS: SensitiveColumn[] = [
  { table: 'executions', column: 'trigger_data', reason: 'May contain user-submitted webhook payloads with PII', currentlyEncrypted: false },
  { table: 'executions', column: 'context', reason: 'Workflow runtime context may contain intermediate data with PII', currentlyEncrypted: false },
  { table: 'executions', column: 'error', reason: 'Error details may contain stack traces with sensitive data', currentlyEncrypted: false },
  { table: 'node_executions', column: 'input', reason: 'Node input may contain API responses with user data', currentlyEncrypted: false },
  { table: 'node_executions', column: 'output', reason: 'Node output may contain API responses with user data', currentlyEncrypted: false },
  { table: 'node_executions', column: 'error', reason: 'Node error details may contain sensitive data', currentlyEncrypted: false },
  { table: 'audit_logs', column: 'metadata', reason: 'Audit metadata may contain user identifiers and action details', currentlyEncrypted: false },
  { table: 'credentials', column: 'data', reason: 'Credential data (OAuth tokens, API keys) — already encrypted via credential-vault', currentlyEncrypted: true },
]

/**
 * Get the encryption status of all sensitive columns. Used by the
 * /api/v1/encryption/status endpoint.
 */
export function getEncryptionStatus(): {
  totalSensitiveColumns: number
  encryptedColumns: number
  plaintextColumns: number
  columns: SensitiveColumn[]
} {
  const encrypted = SENSITIVE_COLUMNS.filter(c => c.currentlyEncrypted).length
  const plaintext = SENSITIVE_COLUMNS.filter(c => !c.currentlyEncrypted).length
  return {
    totalSensitiveColumns: SENSITIVE_COLUMNS.length,
    encryptedColumns: encrypted,
    plaintextColumns: plaintext,
    columns: SENSITIVE_COLUMNS,
  }
}
