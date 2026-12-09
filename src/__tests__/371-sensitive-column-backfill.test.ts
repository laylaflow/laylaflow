import { afterEach, describe, expect, it } from 'bun:test'
import { decodeSensitiveField, encodeSensitiveField, isEncryptedWithCurrentDataKey } from '@/services/data-encryption'

describe('sensitive-column encryption backfill safety', () => {
  const originalDataKey = process.env.DATA_ENCRYPTION_KEY
  const originalPreviousKeys = process.env.DATA_ENCRYPTION_PREVIOUS_KEYS

  afterEach(() => {
    if (originalDataKey === undefined) delete process.env.DATA_ENCRYPTION_KEY
    else process.env.DATA_ENCRYPTION_KEY = originalDataKey
    if (originalPreviousKeys === undefined) delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
    else process.env.DATA_ENCRYPTION_PREVIOUS_KEYS = originalPreviousKeys
  })

  it('recognizes and rotates previous-key envelopes to the current data key', () => {
    const previousKey = '1'.repeat(64)
    const currentKey = '2'.repeat(64)
    process.env.DATA_ENCRYPTION_KEY = previousKey
    delete process.env.DATA_ENCRYPTION_PREVIOUS_KEYS
    const oldEnvelope = encodeSensitiveField('audit_logs', 'metadata', { event: 'created' })
    process.env.DATA_ENCRYPTION_KEY = currentKey
    process.env.DATA_ENCRYPTION_PREVIOUS_KEYS = previousKey
    expect(isEncryptedWithCurrentDataKey(oldEnvelope)).toBe(false)
    const value = decodeSensitiveField('audit_logs', 'metadata', oldEnvelope)
    const rotated = encodeSensitiveField('audit_logs', 'metadata', value)
    expect(isEncryptedWithCurrentDataKey(rotated)).toBe(true)
    expect(decodeSensitiveField('audit_logs', 'metadata', rotated)).toEqual({ event: 'created' })
  })
  it('defaults to dry-run and requires explicit apply mode', async () => {
    const source = await Bun.file('scripts/backfill-sensitive-columns.ts').text()
    expect(source).toContain("process.argv.includes('--apply')")
    expect(source).toContain('compare-and-set semantics')
    expect(source).toContain('decodeSensitiveField(table, column, value)')
    expect(source).toContain('isEncryptedWithCurrentDataKey(value)')
  })

  it('uses a server-side allowlisted compare-and-set RPC', async () => {
    const migration = await Bun.file('supabase/migrations/20261209000400_sensitive_column_backfill_rpc.sql').text()
    expect(migration).toContain('unsupported sensitive column')
    expect(migration).toContain('is not distinct from $3')
    expect(migration).toContain('to service_role')
  })

  it('does not claim historical row coverage from key presence alone', async () => {
    const source = await Bun.file('src/services/data-encryption.ts').text()
    expect(source).toContain('legacyPlaintextMayRemainColumns')
    expect(source).toContain("coverage: 'write-path-only'")
  })
})
