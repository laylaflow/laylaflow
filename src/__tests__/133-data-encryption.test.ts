/**
 * Data encryption service — AES-256-GCM encryption/decryption tests.
 *
 * Confirms the encryption is reversible (encrypt → decrypt → original),
 * uses different ciphertext for the same input (random IV), detects
 * tampering (GCM auth tag), and the data classification table covers
 * all sensitive columns.
 */

import { describe, it, expect, beforeEach } from 'bun:test'
import { encryptJson, decryptJson, isEncrypted, getEncryptionStatus, SENSITIVE_COLUMNS } from '@/services/data-encryption'

// Set the encryption key for tests.
beforeEach(() => {
  process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(64) // 32-byte hex key
})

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
})

describe('isEncrypted', () => {
  it('returns true for a value produced by encryptJson', () => {
    const encrypted = encryptJson({ data: 'test' })
    expect(isEncrypted(encrypted)).toBe(true)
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

  it('executions.trigger_data is NOT yet encrypted', () => {
    const triggerCol = SENSITIVE_COLUMNS.find(c => c.table === 'executions' && c.column === 'trigger_data')
    expect(triggerCol).toBeDefined()
    expect(triggerCol?.currentlyEncrypted).toBe(false)
  })
})

describe('getEncryptionStatus', () => {
  it('returns the right summary counts', () => {
    const status = getEncryptionStatus()
    expect(status.totalSensitiveColumns).toBe(SENSITIVE_COLUMNS.length)
    expect(status.encryptedColumns + status.plaintextColumns).toBe(status.totalSensitiveColumns)
    expect(status.encryptedColumns).toBeGreaterThanOrEqual(1) // credentials.data
    expect(status.plaintextColumns).toBeGreaterThanOrEqual(6) // executions + node_executions + audit_logs
  })

  it('includes the full column list', () => {
    const status = getEncryptionStatus()
    expect(status.columns.length).toBe(SENSITIVE_COLUMNS.length)
  })
})
