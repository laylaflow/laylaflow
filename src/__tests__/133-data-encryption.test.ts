/**
 * Data encryption service — AES-256-GCM encryption/decryption tests.
 *
 * Confirms the encryption is reversible (encrypt → decrypt → original),
 * uses different ciphertext for the same input (random IV), detects
 * tampering (GCM auth tag), and the data classification table covers
 * all sensitive columns.
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import crypto from 'node:crypto'
import { encryptJson, decryptJson, isEncrypted, getEncryptionStatus, SENSITIVE_COLUMNS, encodeSensitiveField, decodeSensitiveField } from '@/services/data-encryption'
import { encryptCredential, decryptCredentialAsync } from '@/services/credential-vault'

// Set the encryption key for tests.
beforeEach(() => {
  process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(64) // 32-byte hex key
})

// The rotation tests below swap keys and populate the decrypt-only key ring;
// always clear it afterwards so other tests see a single-key environment.
// DATA_ENCRYPTION_KEY must be cleared too: bun runs all test files in one
// process, and a leaked key would silently turn on column-at-rest encryption
// for every test file executed after this one.
afterEach(() => {
  delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
  delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
  delete process.env.DATA_ENCRYPTION_KEY
})

const keyIdOf = (keyHex: string) => crypto.createHash('sha256').update(keyHex).digest('hex').slice(0, 8)

describe('encryptJson + decryptJson', () => {
  it('round-trips a simple object', () => {
    const data = { name: 'test', value: 42 }
    const encrypted = encryptJson(data)
    const decrypted = decryptJson(encrypted)
    expect(decrypted).toEqual(data)
  })

  it('round-trips a nested object', () => {
    const data = { user: { email: 'test@example.com', profile: { name: 'Test' } } }
    const encrypted = encryptJson(data)
    const decrypted = decryptJson(encrypted)
    expect(decrypted).toEqual(data)
  })

  it('round-trips an array', () => {
    const data = [1, 'two', { three: 3 }]
    const encrypted = encryptJson(data)
    const decrypted = decryptJson(encrypted)
    expect(decrypted).toEqual(data)
  })

  it('round-trips a string', () => {
    const data = 'sensitive string data'
    const encrypted = encryptJson(data)
    const decrypted = decryptJson(encrypted)
    expect(decrypted).toBe(data)
  })

  it('round-trips null', () => {
    const encrypted = encryptJson(null)
    const decrypted = decryptJson(encrypted)
    expect(decrypted).toBeNull()
  })

  it('produces different ciphertext for the same input (random IV)', () => {
    const data = { value: 'same' }
    const encrypted1 = encryptJson(data)
    const encrypted2 = encryptJson(data)
    expect(encrypted1).not.toBe(encrypted2)
    // Both decrypt to the same value.
    expect(decryptJson(encrypted1)).toEqual(data)
    expect(decryptJson(encrypted2)).toEqual(data)
  })

  it('throws on tampered ciphertext (GCM auth tag verification)', () => {
    const encrypted = encryptJson({ secret: 'data' })
    // Flip a bit in the ciphertext.
    const parts = encrypted.split(':')
    const tamperedCiphertext = parts[2].slice(0, -2) + (parts[2].slice(-2) === '00' ? '01' : '00')
    const tampered = `${parts[0]}:${parts[1]}:${tamperedCiphertext}`
    expect(() => decryptJson(tampered)).toThrow()
  })

  it('throws on tampered auth tag', () => {
    const encrypted = encryptJson({ secret: 'data' })
    const parts = encrypted.split(':')
    // Flip the last character of the auth tag.
    const tamperedTag = parts[1].slice(0, -1) + (parts[1].slice(-1) === '0' ? '1' : '0')
    const tampered = `${parts[0]}:${tamperedTag}:${parts[2]}`
    expect(() => decryptJson(tampered)).toThrow()
  })

  it('throws on invalid format (not iv:authTag:ciphertext)', () => {
    expect(() => decryptJson('invalid')).toThrow()
    expect(() => decryptJson('a:b')).toThrow()
    expect(() => decryptJson('a:b:c:d')).toThrow()
  })

  it('writes the versioned envelope v1:keyId:iv:authTag:ciphertext and round-trips it', () => {
    const data = { plan: 'rotation-ready' }
    const encrypted = encryptJson(data)
    expect(encrypted).toMatch(/^v1:[0-9a-f]{8}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/)
    expect(encrypted).toContain(`v1:${keyIdOf(process.env.DATA_ENCRYPTION_KEY!)}:`)
    expect(isEncrypted(encrypted)).toBe(true)
    expect(decryptJson(encrypted)).toEqual(data)
  })

  it('still decrypts legacy iv:authTag:ciphertext payloads written by the previous format', () => {
    // Construct the payload exactly the way the pre-rotation primitives did:
    // current key, no version prefix, no AAD.
    const key = Buffer.from(process.env.DATA_ENCRYPTION_KEY!, 'hex')
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    let ct = cipher.update(JSON.stringify({ legacy: 'value' }), 'utf8', 'hex')
    ct += cipher.final('hex')
    const legacy = `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct}`
    expect(isEncrypted(legacy)).toBe(true)
    expect(legacy).not.toMatch(/^v1:/)
    expect(decryptJson(legacy)).toEqual({ legacy: 'value' })
  })

  it('decrypts generic JSON envelopes encrypted with a previous DATA_ENCRYPTION_KEY', () => {
    const keyA = 'e'.repeat(64)
    const keyB = 'f'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = keyA
    const encrypted = encryptJson({ secret: 'generic-data-key-rotation' })
    process.env.DATA_ENCRYPTION_KEY = keyB
    process.env.DATA_ENCRYPTION_PREVIOUS_KEYS = keyA
    expect(decryptJson(encrypted)).toEqual({ secret: 'generic-data-key-rotation' })
  })

  it('supports key rotation: old payloads decrypt via CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS, new writes use the new key', () => {
    const keyA = 'b'.repeat(64)
    const keyB = 'c'.repeat(64)
    const keyC = 'd'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = keyA
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
    const encryptedWithA = encryptJson({ secret: 'rotate-me' })

    // Rotate: B becomes current, A moves into the decrypt-only key ring.
    process.env.DATA_ENCRYPTION_KEY = keyB
    process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS = keyA
    expect(decryptJson(encryptedWithA)).toEqual({ secret: 'rotate-me' })

    const encryptedWithB = encryptJson({ secret: 're-encrypted' })
    expect(encryptedWithB).toContain(`v1:${keyIdOf(keyB)}:`)
    expect(decryptJson(encryptedWithB)).toEqual({ secret: 're-encrypted' })

    // Separators: commas and semicolons both work, malformed entries are skipped.
    process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS = `${keyA};not-a-key,${keyC}`
    expect(decryptJson(encryptedWithA)).toEqual({ secret: 'rotate-me' })
  })

  it('fails closed on an unknown keyId (rotated away without PREVIOUS_KEYS)', () => {
    const keyA = 'b'.repeat(64)
    const keyB = 'c'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = keyA
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
    const encryptedWithA = encryptJson({ secret: 'lost-key' })

    process.env.DATA_ENCRYPTION_KEY = keyB
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
    expect(() => decryptJson(encryptedWithA)).toThrow(/Unknown encryption key id/)
  })

  it('fails closed when the previous key in the ring is the wrong key', () => {
    const keyA = 'b'.repeat(64)
    const keyB = 'c'.repeat(64)
    const wrong = 'd'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = keyA
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
    const encryptedWithA = encryptJson({ secret: 'needs-key-a' })

    process.env.DATA_ENCRYPTION_KEY = keyB
    process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS = wrong
    expect(() => decryptJson(encryptedWithA)).toThrow(/Unknown encryption key id/)
  })

  it('binds ciphertext to an AAD context: matching context decrypts, a different one is rejected', () => {
    const encrypted = encryptJson({ bound: true }, 'credential:cred-123')
    expect(decryptJson(encrypted, 'credential:cred-123')).toEqual({ bound: true })
    expect(() => decryptJson(encrypted, 'credential:cred-999')).toThrow()
    expect(() => decryptJson(encrypted)).toThrow()
    // The default context round-trips when neither side supplies one.
    const defaultEnvelope = encryptJson({ plain: true })
    expect(decryptJson(defaultEnvelope)).toEqual({ plain: true })
  })
})

describe('sensitive column key rotation', () => {
  it('decrypts old column ciphertext through DATA_ENCRYPTION_PREVIOUS_KEYS independently of credential keys', () => {
    const keyA = '6'.repeat(64)
    const keyB = '7'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = keyA
    delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
    const oldValue = encodeSensitiveField('executions', 'trigger_data', { secret: 'preserve-me' }) as string

    process.env.DATA_ENCRYPTION_KEY = keyB
    process.env.DATA_ENCRYPTION_PREVIOUS_KEYS = keyA
    expect(decodeSensitiveField('executions', 'trigger_data', oldValue)).toEqual({ secret: 'preserve-me' })
    const newValue = encodeSensitiveField('executions', 'trigger_data', { secret: 'new-key' }) as string
    expect(newValue).toContain(`v1:${keyIdOf(keyB)}:`)
  })

  it('fails closed if the previous data key is absent from its own key ring', () => {
    const keyA = '8'.repeat(64)
    const keyB = '9'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = keyA
    delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
    const oldValue = encodeSensitiveField('executions', 'trigger_data', { secret: 'lost-key' }) as string
    process.env.DATA_ENCRYPTION_KEY = keyB
    delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
    expect(() => decodeSensitiveField('executions', 'trigger_data', oldValue)).toThrow(/DATA_ENCRYPTION_PREVIOUS_KEYS/)
  })
})

describe('isEncrypted', () => {
  it('returns true for a value produced by encryptJson', () => {
    const encrypted = encryptJson({ data: 'test' })
    expect(isEncrypted(encrypted)).toBe(true)
  })

  it('recognizes the versioned envelope but not a tampered key id', () => {
    expect(isEncrypted('v1:deadbeef:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:00')).toBe(true)
    expect(isEncrypted('v1:short:a:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:00')).toBe(false)
    expect(isEncrypted('v2:deadbeef:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:00')).toBe(false)
  })

  it('returns false for a plaintext JSON string', () => {
    expect(isEncrypted('{"key":"value"}')).toBe(false)
    expect(isEncrypted('plain text')).toBe(false)
    expect(isEncrypted('')).toBe(false)
  })

  it('returns false for non-string values', () => {
    expect(isEncrypted(null)).toBe(false)
    expect(isEncrypted(undefined)).toBe(false)
    expect(isEncrypted(42)).toBe(false)
    expect(isEncrypted({})).toBe(false)
  })

  it('returns false for a string with the right number of colons but wrong hex', () => {
    expect(isEncrypted('zzzz:aaaa:bbbb')).toBe(false)
  })
})

describe('SENSITIVE_COLUMNS classification', () => {
  it('lists at least 7 sensitive columns', () => {
    expect(SENSITIVE_COLUMNS.length).toBeGreaterThanOrEqual(7)
  })

  it('every column has a table, column name, and reason', () => {
    for (const col of SENSITIVE_COLUMNS) {
      expect(col.table.length).toBeGreaterThan(0)
      expect(col.column.length).toBeGreaterThan(0)
      expect(col.reason.length).toBeGreaterThan(0)
    }
  })

  it('credentials.data is already encrypted', () => {
    const credCol = SENSITIVE_COLUMNS.find(c => c.table === 'credentials' && c.column === 'data')
    expect(credCol).toBeDefined()
    expect(credCol?.currentlyEncrypted).toBe(true)
  })

  it('executions.trigger_data is NOT yet encrypted by its own mechanism, but is wired', () => {
    const triggerCol = SENSITIVE_COLUMNS.find(c => c.table === 'executions' && c.column === 'trigger_data')
    expect(triggerCol).toBeDefined()
    expect(triggerCol?.currentlyEncrypted).toBe(false)
    // The field codec now covers the write/read sites; activation is gated on
    // DATA_ENCRYPTION_KEY (see getEncryptionStatus tests).
    expect(triggerCol?.wired).toBe(true)
  })
})

describe('getEncryptionStatus', () => {
  it('returns the right summary counts', () => {
    // Dormant state: no DATA_ENCRYPTION_KEY — only the credential-vault column
    // is active; every codec-wired column reports wired but inactive.
    delete process.env.DATA_ENCRYPTION_KEY
    const dormant = getEncryptionStatus()
    expect(dormant.totalSensitiveColumns).toBe(SENSITIVE_COLUMNS.length)
    expect(dormant.columnEncryptionEnabled).toBe(false)
    expect(dormant.encryptedColumns + dormant.plaintextColumns).toBe(dormant.totalSensitiveColumns)
    expect(dormant.encryptedColumns).toBeGreaterThanOrEqual(1) // credentials.data
    expect(dormant.plaintextColumns).toBeGreaterThanOrEqual(6) // executions + node_executions + audit_logs
    expect(dormant.columns.find(c => c.table === 'credentials')?.active).toBe(true)
    expect(dormant.columns.find(c => c.table === 'executions')?.active).toBe(false)

    // Active state: a valid DATA_ENCRYPTION_KEY activates every wired column.
    process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(64)
    const active = getEncryptionStatus()
    expect(active.columnEncryptionEnabled).toBe(true)
    expect(active.encryptedColumns).toBe(active.totalSensitiveColumns)
    expect(active.plaintextColumns).toBe(0)
    expect(active.columns.every(c => c.active)).toBe(true)
  })

  it('includes the full column list', () => {
    const status = getEncryptionStatus()
    expect(status.columns.length).toBe(SENSITIVE_COLUMNS.length)
  })
})

describe('credential-vault versioned envelope (encryptCredential / decryptCredentialAsync)', () => {
  beforeEach(() => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = '1'.repeat(64)
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
  })

  it('writes the versioned envelope and round-trips it', async () => {
    const payload = { apiKey: 'sk-live-rotation', accountId: 'acct_9' }
    const encrypted = encryptCredential(payload)
    expect(encrypted).toMatch(/^v1:[0-9a-f]{8}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/)
    expect(encrypted).toContain(`v1:${keyIdOf(process.env.CREDENTIAL_ENCRYPTION_KEY!)}:`)
    expect(await decryptCredentialAsync(encrypted)).toEqual(payload)
  })

  it('decrypts payloads written with the previous key after a rotation', async () => {
    const keyA = '2'.repeat(64)
    const keyB = '3'.repeat(64)
    process.env.CREDENTIAL_ENCRYPTION_KEY = keyA
    const encryptedWithA = encryptCredential({ token: 'legacy-cred' })

    process.env.CREDENTIAL_ENCRYPTION_KEY = keyB
    process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS = keyA
    expect(await decryptCredentialAsync(encryptedWithA)).toEqual({ token: 'legacy-cred' })
  })

  it('fails closed on an unknown keyId', async () => {
    const keyA = '4'.repeat(64)
    const keyB = '5'.repeat(64)
    process.env.CREDENTIAL_ENCRYPTION_KEY = keyA
    const encryptedWithA = encryptCredential({ token: 'orphaned' })
    process.env.CREDENTIAL_ENCRYPTION_KEY = keyB
    delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
    await expect(decryptCredentialAsync(encryptedWithA)).rejects.toThrow(/Unknown encryption key id/)
  })
})
