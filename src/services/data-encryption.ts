/**
 * Data encryption service — generalized AES-256-GCM encryption for
 * sensitive JSONB fields at rest.
 *
 * Generic JSON envelopes use DATA_ENCRYPTION_KEY when present, falling back
 * to CREDENTIAL_ENCRYPTION_KEY for legacy compatibility. Sensitive database
 * columns use DATA_ENCRYPTION_KEY exclusively and its own decrypt-only key ring.
 *
 * Envelope format (versioned, rotation-ready):
 *   v1:<keyId>:<iv>:<authTag>:<ciphertext>   (all hex)
 * where keyId is the first 8 hex chars of sha256 of the key's hex string.
 * Encryption ALWAYS writes the versioned envelope with the current key.
 * Decryption accepts the versioned envelope (key selected from the key ring
 * by keyId) and the legacy `iv:authTag:ciphertext` format (current key, no
 * AAD), so values written before key rotation keep decrypting.
 *
 * Generic JSON / credential key rotation uses CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS.
 * Sensitive-column rotation uses DATA_ENCRYPTION_PREVIOUS_KEYS. Keep each old
 * 32-byte key in its matching decrypt-only ring until its ciphertext is re-encrypted.
 *
 * Usage pattern (for new code that opts into encryption):
 *   const encrypted = encryptJson(data)
 *   // store `encrypted` in the DB column
 *   // ...
 *   const decrypted = decryptJson(encrypted)
 *
 * Column-at-rest wiring: encodeSensitiveField/decodeSensitiveField wire the
 * SENSITIVE_COLUMNS registry into execution, node checkpoint, audit and
 * Virtual Office data paths. They activate on DATA_ENCRYPTION_KEY ONLY.
 * Production requires that key and refuses plaintext writes when it is absent;
 * non-production environments retain plaintext compatibility for local tests.
 */

import crypto from 'node:crypto'

const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const AUTH_TAG_LENGTH = 16
const ENVELOPE_VERSION = 'v1'
const KEY_ID_LENGTH = 8

export class EncryptionConfigurationError extends Error {
  constructor(message = 'DATA_ENCRYPTION_KEY must be a valid 32-byte hexadecimal key in production') {
    super(message)
    this.name = 'EncryptionConfigurationError'
  }
}

function isValidKeyHex(value: string | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value)
}

/**
 * AES-GCM additional authenticated data. When a `context` is supplied it MUST be
 * identical at encrypt and decrypt time (GCM verification fails otherwise), which
 * cryptographically binds the ciphertext to that context. By default a constant
 * string is used so no caller has to thread an identity through; row-binding
 * (e.g. `credential:<id>` at both the encrypt and the decrypt site) is available
 * for future use once callers can supply the same identity on both sides.
 */
const DEFAULT_AAD = 'laylaflow:aes-256-gcm:v1'

function currentKeyHex(): string {
  const keyHex = process.env.DATA_ENCRYPTION_KEY || process.env.CREDENTIAL_ENCRYPTION_KEY
  if (!isValidKeyHex(keyHex)) {
    throw new EncryptionConfigurationError('DATA_ENCRYPTION_KEY or CREDENTIAL_ENCRYPTION_KEY must be a valid 32-byte hexadecimal key')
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
  for (const keyHex of [currentKeyHex(), ...previousKeyHexes(), ...previousDataKeyHexes()]) {
    if (keyIdForKeyHex(keyHex) === keyId) return Buffer.from(keyHex, 'hex')
  }
  return null
}

/** Previous DATA_ENCRYPTION_KEY values are independent of credential-vault keys. */
function previousDataKeyHexes(): string[] {
  return (process.env.DATA_ENCRYPTION_PREVIOUS_KEYS || '')
    .split(/[,;]/)
    .map(entry => entry.trim())
    .filter(isValidKeyHex)
}

function dataKeyForKeyId(keyId: string): Buffer | null {
  const current = process.env.DATA_ENCRYPTION_KEY
  for (const keyHex of [current, ...previousDataKeyHexes()]) {
    if (isValidKeyHex(keyHex) && keyIdForKeyHex(keyHex) === keyId) return Buffer.from(keyHex, 'hex')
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
  return sealEnvelope(currentKeyHex(), data, context ?? DEFAULT_AAD)
}

/**
 * Shared envelope builder: AES-256-GCM over the JSON encoding of `data`,
 * sealed with the key whose hex string is `keyHex` (explicit, so callers can
 * seal with a key that is NOT the ambient env key — e.g. the column-at-rest
 * codec below pins DATA_ENCRYPTION_KEY independently of the credential vault).
 */
function sealEnvelope(keyHex: string, data: unknown, aad: string): string {
  const key = Buffer.from(keyHex, 'hex')
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const json = JSON.stringify(data)
  let encrypted = cipher.update(json, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return `${ENVELOPE_VERSION}:${keyIdForKeyHex(keyHex)}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`
}

/* ------------------------------------------------------------------ */
/* Column-at-rest field codec                                          */
/*                                                                     */
/* Wires the SENSITIVE_COLUMNS registry to real data paths:            */
/*   encodeSensitiveField(...) at every write site,                    */
/*   decodeSensitiveField(...) at every read site.                     */
/*                                                                     */
/* Activation policy (explicit degradation, observable via             */
/* getEncryptionStatus): column encryption uses ONLY DATA_ENCRYPTION_KEY. */
/* When unset, writes stay plaintext and reads pass plaintext through  */
/* (the two states are mixed-row safe: readers accept both). When set,  */
/* all wired columns are sealed. The key is deliberately independent of */
/* CREDENTIAL_ENCRYPTION_KEY (the credential vault key) so enabling or  */
/* rotating one does not affect the other.                              */
/*                                                                     */
/* AES-GCM AAD binds every ciphertext to `laylaflow:v1:<table>:<column>` */
/* so a ciphertext cannot be transplanted to another column or table    */
/* without failing GCM verification. Row-level binding is a future      */
/* refinement (audit_logs rows get DB-generated ids, unavailable at     */
/* write time).                                                        */
/* ------------------------------------------------------------------ */

const FIELD_AAD_PREFIX = 'laylaflow:v1'

/** AAD context that cryptographically binds a ciphertext to its table and column. */
function fieldAad(table: string, column: string): string {
  return `${FIELD_AAD_PREFIX}:${table}:${column}`
}

/**
 * Whether column-at-rest encryption is ACTIVE for wired columns.
 * True only when DATA_ENCRYPTION_KEY is a valid 32-byte hex key. Never
 * consults CREDENTIAL_ENCRYPTION_KEY: the credential vault key must not
 * silently turn on column encryption.
 */
export function isColumnEncryptionEnabled(): boolean {
  return isValidKeyHex(process.env.DATA_ENCRYPTION_KEY)
}

/**
 * Encode a sensitive column value for persistence (write sites).
 *
 * - No key configured: plaintext compatibility is permitted only outside production.
 * - null/undefined: returned unchanged (JSONB null semantics are preserved).
 * - Otherwise: JSON-seals the value into the versioned envelope with the
 *   current DATA_ENCRYPTION_KEY and `laylaflow:v1:<table>:<column>` AAD.
 */
export function encodeSensitiveField(table: string, column: string, value: unknown): unknown {
  if (value === null || value === undefined) return value
  const keyHex = process.env.DATA_ENCRYPTION_KEY
  if (!isValidKeyHex(keyHex)) {
    if (process.env.NODE_ENV === 'production') throw new EncryptionConfigurationError()
    return value
  }
  return sealEnvelope(keyHex, value, fieldAad(table, column))
}

/**
 * Decode a sensitive column value after retrieval (read sites).
 *
 * - Anything that is not an envelope (plaintext rows written before the key
 *   was set) passes through unchanged, so encrypted and legacy plaintext rows
 *   can coexist during migration.
 * - An envelope MUST decrypt: the key ring is DATA_ENCRYPTION_KEY plus
 *   CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS (decrypt-only). A missing key or an
 *   unknown keyId throws (fail closed) rather than returning the ciphertext.
 * - GCM verification enforces the `laylaflow:v1:<table>:<column>` AAD, so an
 *   envelope moved to another column/table fails loudly.
 */
export function decodeSensitiveField(table: string, column: string, value: unknown): unknown {
  if (!isEncrypted(value)) return value
  const envelope = value as string
  const parts = envelope.split(':')
  const aad = fieldAad(table, column)
  if (parts.length === 5 && parts[0] === ENVELOPE_VERSION) {
    const keyHex = process.env.DATA_ENCRYPTION_KEY
    if (!keyHex || keyHex.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
      throw new Error(`Cannot decrypt ${table}.${column}: DATA_ENCRYPTION_KEY is not configured but the stored value is encrypted`)
    }
    const key = dataKeyForKeyId(parts[1])
    if (!key) {
      throw new Error(`Cannot decrypt ${table}.${column}: unknown encryption key id ${parts[1]} — add the previous key to DATA_ENCRYPTION_PREVIOUS_KEYS`)
    }
    return JSON.parse(openEnvelope(key, parts[2], parts[3], parts[4], aad))
  }
  // Legacy `iv:authTag:ciphertext` envelopes were never written by the field
  // codec (it always seals with the keyId form), so a legacy-shaped string in
  // a sensitive column is not decryptable with the field AAD — surface it.
  throw new Error(`Cannot decrypt ${table}.${column}: unexpected legacy envelope in a sensitive column`)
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

/** True only for a field envelope sealed with the currently configured DATA key. */
export function isEncryptedWithCurrentDataKey(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const parts = value.split(':')
  const currentKey = process.env.DATA_ENCRYPTION_KEY
  return parts.length === 5
    && parts[0] === ENVELOPE_VERSION
    && isValidKeyHex(currentKey)
    && parts[1] === keyIdForKeyHex(currentKey)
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
  /**
   * Whether the encryption code path is wired into this column's write and
   * read sites (executions/node_executions/audit_logs: the field codec;
   * credentials.data: the credential vault). Wiring is a code fact, not a
   * runtime state.
   */
  wired: boolean
  /**
   * Whether the column is encrypted by a configured, independent mechanism
   * regardless of DATA_ENCRYPTION_KEY (only the credential vault qualifies).
   */
  currentlyEncrypted: boolean
}

export const SENSITIVE_COLUMNS: SensitiveColumn[] = [
  { table: 'executions', column: 'trigger_data', reason: 'May contain user-submitted webhook payloads with PII', wired: true, currentlyEncrypted: false },
  { table: 'executions', column: 'context', reason: 'Workflow runtime context may contain intermediate data with PII', wired: true, currentlyEncrypted: false },
  { table: 'executions', column: 'error', reason: 'Error details may contain stack traces with sensitive data', wired: true, currentlyEncrypted: false },
  { table: 'node_executions', column: 'input', reason: 'Node input may contain API responses with user data', wired: true, currentlyEncrypted: false },
  { table: 'node_executions', column: 'output', reason: 'Node output may contain API responses with user data', wired: true, currentlyEncrypted: false },
  { table: 'node_executions', column: 'error', reason: 'Node error details may contain sensitive data', wired: true, currentlyEncrypted: false },
  { table: 'audit_logs', column: 'metadata', reason: 'Audit metadata may contain user identifiers and action details', wired: true, currentlyEncrypted: false },
  { table: 'virtual_office_runs', column: 'context', reason: 'Virtual Office run context can contain employee and customer data', wired: true, currentlyEncrypted: false },
  { table: 'virtual_office_runs', column: 'job', reason: 'Virtual Office job payload can contain user-submitted data', wired: true, currentlyEncrypted: false },
  { table: 'office_run_steps', column: 'input', reason: 'Virtual Office step input can contain sensitive workflow data', wired: true, currentlyEncrypted: false },
  { table: 'office_run_steps', column: 'output', reason: 'Virtual Office step output can contain sensitive workflow data', wired: true, currentlyEncrypted: false },
  { table: 'credentials', column: 'data', reason: 'Credential data (OAuth tokens, API keys) — encrypted via credential-vault with CREDENTIAL_ENCRYPTION_KEY', wired: true, currentlyEncrypted: true },
]

/**
 * Get the encryption status of all sensitive columns. Used by the
 * /api/v1/encryption/status endpoint.
 *
 * Truth model per column:
 *   wired   — code paths encode/decode this column (static fact)
 *   active  — writes are sealed right now: wired AND either the column's own
 *             mechanism is live (credentials.data via the vault key) or
 *             column encryption is enabled (DATA_ENCRYPTION_KEY configured)
 *   columnEncryptionEnabled — the top-level DATA_ENCRYPTION_KEY state, so
 *             operators can tell "wired but dormant" from "active"
 */
export function getEncryptionStatus(): {
  totalSensitiveColumns: number
  encryptedColumns: number
  plaintextColumns: number
  columnEncryptionEnabled: boolean
  legacyPlaintextMayRemainColumns: number
  coverage: 'write-path-only'
  columns: Array<SensitiveColumn & { active: boolean; legacyPlaintextMayRemain: boolean }>
} {
  const columnEncryptionEnabled = isColumnEncryptionEnabled()
  const withActivity = SENSITIVE_COLUMNS.map(c => ({
    ...c,
    active: c.currentlyEncrypted || (c.wired && columnEncryptionEnabled),
    // Enabling encryption protects new writes; historical plaintext rows need
    // the explicit compare-and-set backfill before coverage can be claimed.
    legacyPlaintextMayRemain: c.wired && !c.currentlyEncrypted && columnEncryptionEnabled,
  }))
  const encrypted = withActivity.filter(c => c.active).length
  return {
    totalSensitiveColumns: SENSITIVE_COLUMNS.length,
    encryptedColumns: encrypted,
    plaintextColumns: withActivity.filter(c => !c.active).length,
    columnEncryptionEnabled,
    legacyPlaintextMayRemainColumns: withActivity.filter(c => c.legacyPlaintextMayRemain).length,
    coverage: 'write-path-only',
    columns: withActivity,
  }
}
