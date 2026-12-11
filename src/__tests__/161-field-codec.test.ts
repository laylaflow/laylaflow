const writableEnv = process.env as Record<string, string | undefined>
/**
 * Column-at-rest field codec tests (encodeSensitiveField / decodeSensitiveField).
 *
 * Verifies the wiring contract for the SENSITIVE_COLUMNS registry:
 * - round-trip under a configured DATA_ENCRYPTION_KEY
 * - plaintext passthrough without a key only outside production
 * - production writes fail closed without a valid DATA_ENCRYPTION_KEY
 * - null/undefined preservation
 * - AAD column binding: an envelope from another table/column fails loudly
 * - key rotation: envelopes sealed with the previous key still decrypt via the
 *   decrypt-only key ring; unknown keyIds fail closed
 * - tampering detection (GCM auth tag)
 * - fail-closed reads when the key disappears after writes
 */

import { describe, it, expect, afterEach } from 'bun:test'
import crypto from 'node:crypto'
import {
  encodeSensitiveField,
  decodeSensitiveField,
  isEncrypted,
  isColumnEncryptionEnabled,
} from '@/services/data-encryption'

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)
const keyIdOf = (keyHex: string) => crypto.createHash('sha256').update(keyHex).digest('hex').slice(0, 8)

const originalNodeEnv = writableEnv.NODE_ENV

afterEach(() => {
  // bun runs all test files in one process: a leaked key would silently turn
  // on column encryption for every later test file.
  delete process.env.DATA_ENCRYPTION_KEY
  delete process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS
  delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
  if (originalNodeEnv === undefined) delete writableEnv.NODE_ENV
  else writableEnv.NODE_ENV = originalNodeEnv
})

describe('isColumnEncryptionEnabled', () => {
  it('is false without a key and true with a valid 32-byte hex key', () => {
    delete process.env.DATA_ENCRYPTION_KEY
    expect(isColumnEncryptionEnabled()).toBe(false)
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    expect(isColumnEncryptionEnabled()).toBe(true)
  })

  it('never consults CREDENTIAL_ENCRYPTION_KEY', () => {
    delete process.env.DATA_ENCRYPTION_KEY
    // Save/restore: other test files set CREDENTIAL_ENCRYPTION_KEY at module
    // scope and rely on it later in the same process; never break that chain.
    const previousCredentialKey = process.env.CREDENTIAL_ENCRYPTION_KEY
    try {
      process.env.CREDENTIAL_ENCRYPTION_KEY = '1'.repeat(64)
      expect(isColumnEncryptionEnabled()).toBe(false)
    } finally {
      if (previousCredentialKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY
      else process.env.CREDENTIAL_ENCRYPTION_KEY = previousCredentialKey
    }
  })
})

describe('encodeSensitiveField / decodeSensitiveField', () => {
  it('round-trips an object under a configured key', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const value = { email: 'user@example.com', payload: { token: 'secret-value' } }
    const sealed = encodeSensitiveField('executions', 'trigger_data', value)
    expect(typeof sealed).toBe('string')
    expect(isEncrypted(sealed)).toBe(true)
    expect(sealed as string).toContain(`v1:${keyIdOf(KEY_A)}:`)
    expect(sealed as string).not.toContain('user@example.com')
    expect(decodeSensitiveField('executions', 'trigger_data', sealed)).toEqual(value)
  })

  it('produces different ciphertext for the same value (random IV)', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const a = encodeSensitiveField('executions', 'context', { n: 1 }) as string
    const b = encodeSensitiveField('executions', 'context', { n: 1 }) as string
    expect(a).not.toBe(b)
    expect(decodeSensitiveField('executions', 'context', a)).toEqual({ n: 1 })
    expect(decodeSensitiveField('executions', 'context', b)).toEqual({ n: 1 })
  })

  it('passes plaintext through without a key only outside production', () => {
    writableEnv.NODE_ENV = 'test'
    delete process.env.DATA_ENCRYPTION_KEY
    const value = { endpoint: 'https://api.example.com/v1', body: { q: 'hi' } }
    expect(encodeSensitiveField('node_executions', 'output', value)).toBe(value)
    expect(decodeSensitiveField('node_executions', 'output', value)).toBe(value)
  })

  it('fails closed on production writes when the key is missing or malformed', () => {
    writableEnv.NODE_ENV = 'production'
    delete process.env.DATA_ENCRYPTION_KEY
    const value = { email: 'customer@example.com' }
    expect(() => encodeSensitiveField('executions', 'trigger_data', value)).toThrow(/DATA_ENCRYPTION_KEY/)
    process.env.DATA_ENCRYPTION_KEY = 'z'.repeat(64)
    expect(() => encodeSensitiveField('executions', 'trigger_data', value)).toThrow(/DATA_ENCRYPTION_KEY/)
    expect(isColumnEncryptionEnabled()).toBe(false)
  })

  it('preserves null and undefined through encode and decode', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    expect(encodeSensitiveField('executions', 'error', null)).toBeNull()
    expect(encodeSensitiveField('executions', 'error', undefined)).toBeUndefined()
    expect(decodeSensitiveField('executions', 'error', null)).toBeNull()
    expect(decodeSensitiveField('executions', 'error', undefined)).toBeUndefined()
  })

  it('binds ciphertext to the table and column via AAD (transplant fails)', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const sealed = encodeSensitiveField('executions', 'context', { step: 'branch-a' }) as string
    // Same value stored in a different column: decode must refuse (GCM AAD mismatch).
    expect(() => decodeSensitiveField('executions', 'error', sealed)).toThrow()
    expect(() => decodeSensitiveField('node_executions', 'context', sealed)).toThrow()
    expect(() => decodeSensitiveField('node_executions', 'input', sealed)).toThrow()
  })

  it('detects tampering with the ciphertext', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const sealed = encodeSensitiveField('executions', 'trigger_data', { userId: 'u_1' }) as string
    const parts = sealed.split(':')
    const tampered = [...parts.slice(0, 4), parts[4].slice(0, -2) + (parts[4].endsWith('aa') ? 'bb' : 'aa')].join(':')
    expect(() => decodeSensitiveField('executions', 'trigger_data', tampered)).toThrow()
  })

  it('decrypts envelopes sealed with a previous key via the rotation ring', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const sealed = encodeSensitiveField('audit_logs', 'metadata', { ip: '10.0.0.9' }) as string
    // Rotate: current key becomes KEY_B, KEY_A moves into the decrypt-only ring.
    process.env.DATA_ENCRYPTION_KEY = KEY_B
    process.env.DATA_ENCRYPTION_PREVIOUS_KEYS = KEY_A
    expect(decodeSensitiveField('audit_logs', 'metadata', sealed)).toEqual({ ip: '10.0.0.9' })
  })

  it('fails closed when the key id is unknown after rotation', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const sealed = encodeSensitiveField('executions', 'context', { k: 'v' }) as string
    process.env.DATA_ENCRYPTION_KEY = KEY_B
    expect(() => decodeSensitiveField('executions', 'context', sealed)).toThrow(/unknown encryption key id/i)
  })

  it('fails closed on decrypt when the key disappears after writes', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const sealed = encodeSensitiveField('executions', 'trigger_data', { email: 'x@y.z' }) as string
    delete process.env.DATA_ENCRYPTION_KEY
    expect(() => decodeSensitiveField('executions', 'trigger_data', sealed)).toThrow(/DATA_ENCRYPTION_KEY is not configured/)
  })

  it('passes legacy plaintext rows through beside envelopes (mixed-era reads)', () => {
    process.env.DATA_ENCRYPTION_KEY = KEY_A
    const legacy = { kind: 'webhook', payload: { ok: true } }
    expect(decodeSensitiveField('executions', 'trigger_data', legacy)).toBe(legacy)
  })
})
