/**
 * Data encryption service — generalized AES-256-GCM encryption for
 * sensitive JSONB fields at rest.
 *
 * Strictly additive: a new file. No existing code is modified. The
 * existing credential-vault.ts continues to encrypt credentials; this
 * service generalizes the same AES-256-GCM pattern for any JSONB
 * data (trigger_data, context, input, output, error, metadata).
 *
 * The service uses the same CREDENTIAL_ENCRYPTION_KEY env var (or a
 * separate DATA_ENCRYPTION_KEY if set) — a 32-byte hex string. All
 * encrypted values use the format: `iv:authTag:ciphertext` (hex).
 *
 * Usage pattern (for new code that opts into encryption):
 *   const encrypted = encryptJson(data)
 *   // store `encrypted` in the DB column
 *   // ...
 *   const decrypted = decryptJson(encrypted)
 *
 * The DATA_CLASSIFICATION table below defines which columns are
 * sensitive and should be encrypted. Existing code is NOT modified
 * — this is opt-in for new code paths.
 */

import crypto from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16

function getKey(): Buffer {
  const keyHex = process.env.DATA_ENCRYPTION_KEY || process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!keyHex || keyHex.length !== 64) {
    throw new Error('DATA_ENCRYPTION_KEY (or CREDENTIAL_ENCRYPTION_KEY) must be a 32-byte hex string (64 chars)')
  }
  return Buffer.from(keyHex, 'hex')
}

/**
 * Encrypt any JSON-serializable value. Returns a hex string in the
 * format `iv:authTag:ciphertext`. The same value encrypted twice
 * produces different ciphertext (random IV).
 */
export function encryptJson(data: unknown): string {
  const key = getKey()
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  const json = JSON.stringify(data)
  let encrypted = cipher.update(json, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`
}

/**
 * Decrypt a value encrypted by encryptJson. Returns the original
 * JSON-parsed value. Throws if the ciphertext is tampered with (GCM
 * auth tag verification fails).
 */
export function decryptJson(encryptedData: string): unknown {
  const key = getKey()
  const parts = encryptedData.split(':')
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted data format (expected iv:authTag:ciphertext)')
  }
  const [ivHex, authTagHex, encrypted] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  if (iv.length !== IV_LENGTH) {
    throw new Error('Invalid IV length')
  }
  if (authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error('Invalid auth tag length')
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(encrypted, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return JSON.parse(decrypted)
}

/**
 * Decrypt asynchronously (for use in async contexts). Same as
 * decryptJson but returns a Promise.
 */
export async function decryptJsonAsync(encryptedData: string): Promise<unknown> {
  return decryptJson(encryptedData)
}

/**
 * Check whether a string looks like an encrypted value (starts with
 * hex IV + auth tag). Used to detect whether a column contains
 * encrypted or plaintext data — important during the gradual migration.
 */
export function isEncrypted(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const parts = value.split(':')
  if (parts.length !== 3) return false
  // IV is 12 bytes = 24 hex chars; auth tag is 16 bytes = 32 hex chars.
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
