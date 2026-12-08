/**
 * Audit metadata column-at-rest encryption — wiring tests.
 *
 * Proves that both audit-log write sites (writeAuditLog's plain fallback
 * insert and writeChainedAuditLog's chained insert) seal audit_logs.metadata
 * with the field codec when DATA_ENCRYPTION_KEY is configured, stay
 * plaintext (passthrough) when it is not, and that the stored envelope
 * round-trips back to the original object via decodeSensitiveField.
 *
 * Also proves encrypting metadata does NOT affect chain verification:
 * the chain hash input never includes metadata (see
 * audit-log-chaining.ts hashInput), so verifyAuditChain stays valid with
 * sealed metadata.
 *
 * ENV HYGIENE: DATA_ENCRYPTION_KEY is set in beforeEach and deleted in
 * afterEach (plus a file-level safety net) — other test files in this
 * suite must never observe the key set.
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { encodeSensitiveField, decodeSensitiveField, isEncrypted } from '@/services/data-encryption'
import { verifyAuditChain } from '@/services/audit-log-chaining'
import { writeAuditLog, __resetAuditChainStateForTests } from '@/services/audit-log'

const KEY = 'a'.repeat(64) // 32-byte hex key

const ORIGINAL_METADATA = {
  user_id: 'user-9',
  email: 'person@example.com',
  detail: { ip: '10.0.0.1', plan: 'pro' },
}

type Row = Record<string, unknown>

const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from

// ─── In-memory stand-in for supabaseAdmin.from('audit_logs') ───
// Same style as 131-audit-log-chaining.test.ts. Supports exactly the query
// shapes the audit code uses and CAPTURES every insert payload so tests can
// assert on what would have been written to the column.

interface CapturedDb {
  /** Rows the fake "database" holds (successful inserts). */
  rows: Row[]
  /** Every insert payload handed to the fake client, successful or not. */
  inserts: Row[]
}

type FakeMode =
  | 'chained' // chain columns exist: chained read + insert succeed
  | 'old-db' // migration 0096 not applied: chain read fails structurally

function installFakeAuditDb(mode: FakeMode): CapturedDb {
  const db: CapturedDb = { rows: [], inserts: [] }

  const fakeFrom = (table: string) => {
    if (table !== 'audit_logs') throw new Error(`fake audit db: unexpected table ${table}`)

    const filters: Array<(r: Row) => boolean> = []
    const matches = () => db.rows.filter(r => filters.every(f => f(r)))
    const builder: Record<string, any> = {}
    builder.select = () => builder
    builder.eq = (field: string, value: unknown) => {
      filters.push(r => r[field] === value)
      return builder
    }
    builder.not = (field: string, op: string, value: unknown) => {
      if (op === 'is' && value === null) filters.push(r => r[field] !== null && r[field] !== undefined)
      return builder
    }
    builder.order = () => builder
    builder.limit = () => builder
    // Paged verify read (verifyAuditChain reads in pages of 1,000).
    builder.range = (from: number, to: number) => {
      const ordered = matches().sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)))
      return Promise.resolve({ data: ordered.slice(from, to + 1), error: null })
    }

    builder.maybeSingle = async () => {
      // maybeSingle on audit_logs is only used by the prev-entry chain read.
      if (mode === 'old-db') {
        return { data: null, error: { message: 'PGRST204: column audit_logs.entry_hash does not exist (schema cache)' } }
      }
      const newest = matches().sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)))
      return { data: newest[0] ?? null, error: null }
    }

    builder.insert = (row: Row) => {
      db.inserts.push({ ...row })
      if (mode === 'old-db' && 'entry_hash' in row) {
        return Promise.resolve({ data: null, error: { message: 'column audit_logs.prev_hash of relation audit_logs does not exist (42703)' } })
      }
      db.rows.push({ ...row })
      return Promise.resolve({ data: [row], error: null })
    }

    // Awaited bare builder (verifyAuditChain read) resolves filtered rows
    // ordered by created_at ascending.
    Object.defineProperty(builder, 'then', {
      value: (resolve: (v: { data: Row[]; error: null }) => void) => {
        const ordered = matches().sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)))
        resolve({ data: ordered, error: null })
      },
      configurable: true,
    })

    return builder
  }

  ;(supabaseAdmin as unknown as { from: unknown }).from = fakeFrom
  return db
}

// ENV HYGIENE — the file-level safety net: whatever a test does, the key is
// gone by the end of it and the fake supabase client is restored.
afterEach(() => {
  delete process.env.DATA_ENCRYPTION_KEY
  ;(supabaseAdmin as unknown as { from: unknown }).from = originalFrom
})

// ─── Codec behavior for the audit_logs.metadata column ───

describe('audit_logs.metadata codec — key configured (envelope mode)', () => {
  beforeEach(() => {
    process.env.DATA_ENCRYPTION_KEY = KEY
  })

  it('encodeSensitiveField returns an isEncrypted v1-envelope for metadata objects', () => {
    const encoded = encodeSensitiveField('audit_logs', 'metadata', ORIGINAL_METADATA)
    expect(typeof encoded).toBe('string')
    expect(isEncrypted(encoded)).toBe(true)
    expect(String(encoded)).toMatch(/^v1:[0-9a-f]{8}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/)
  })

  it('the envelope does not contain plaintext fragments of the metadata', () => {
    const encoded = String(encodeSensitiveField('audit_logs', 'metadata', ORIGINAL_METADATA))
    expect(encoded).not.toContain('person@example.com')
    expect(encoded).not.toContain('user-9')
    expect(encoded).not.toContain('10.0.0.1')
  })

  it('decodeSensitiveField round-trips the envelope back to the original object', () => {
    const encoded = encodeSensitiveField('audit_logs', 'metadata', ORIGINAL_METADATA)
    const decoded = decodeSensitiveField('audit_logs', 'metadata', encoded)
    expect(decoded).toEqual(ORIGINAL_METADATA)
    expect(decoded).not.toBe(ORIGINAL_METADATA) // a fresh object from JSON.parse
  })

  it('decoding against the wrong table/column context throws (AAD binding)', () => {
    const encoded = encodeSensitiveField('audit_logs', 'metadata', ORIGINAL_METADATA)
    // Wrong table → GCM verification must fail loudly, not return plaintext.
    expect(() => decodeSensitiveField('executions', 'metadata', encoded)).toThrow()
    // Correct context still works.
    expect(decodeSensitiveField('audit_logs', 'metadata', encoded)).toEqual(ORIGINAL_METADATA)
  })

  it('plaintext (pre-encryption era) values still pass through the decoder with a key set', () => {
    // Mixed-row safety: legacy plaintext rows stay readable after the key is enabled.
    const legacy = '{"legacy":"row"}'
    expect(decodeSensitiveField('audit_logs', 'metadata', legacy)).toBe(legacy)
  })

  it('null metadata passes through unchanged (JSONB null semantics)', () => {
    expect(encodeSensitiveField('audit_logs', 'metadata', null)).toBeNull()
  })
})

describe('audit_logs.metadata codec — key unset (plaintext mode)', () => {
  beforeEach(() => {
    delete process.env.DATA_ENCRYPTION_KEY
  })

  it('decodeSensitiveField passes plaintext objects through unchanged', () => {
    const decoded = decodeSensitiveField('audit_logs', 'metadata', ORIGINAL_METADATA)
    expect(decoded).toEqual(ORIGINAL_METADATA)
    expect(decoded).toBe(ORIGINAL_METADATA) // passthrough, not a copy
  })

  it('decodeSensitiveField FAILS CLOSED when the key is unset but the value is an envelope', () => {
    // Produce an envelope while the key is configured...
    process.env.DATA_ENCRYPTION_KEY = KEY
    const encoded = encodeSensitiveField('audit_logs', 'metadata', ORIGINAL_METADATA)
    expect(isEncrypted(encoded)).toBe(true)
    // ...then remove it, as an operator misconfiguration would.
    delete process.env.DATA_ENCRYPTION_KEY
    expect(() => decodeSensitiveField('audit_logs', 'metadata', encoded)).toThrow(
      /DATA_ENCRYPTION_KEY is not configured but the stored value is encrypted/,
    )
  })
})

// ─── Wired write paths ───

describe('writeAuditLog — chained insert seals metadata when a key is set', () => {
  beforeEach(() => {
    process.env.DATA_ENCRYPTION_KEY = KEY
    __resetAuditChainStateForTests()
  })

  it('stores an envelope in the chained insert and the chain still verifies', async () => {
    const db = installFakeAuditDb('chained')

    await writeAuditLog({
      orgId: 'org-x',
      userId: 'u-1',
      action: 'workflow.run',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      metadata: ORIGINAL_METADATA,
    })

    expect(db.inserts).toHaveLength(1)
    const inserted = db.inserts[0]

    // The persisted metadata is an encrypted envelope, not the raw object.
    expect(isEncrypted(inserted.metadata)).toBe(true)
    expect(String(inserted.metadata)).toMatch(/^v1:/)
    expect(String(inserted.metadata)).not.toContain('person@example.com')

    // The envelope decodes back to exactly what the caller passed in.
    const decoded = decodeSensitiveField('audit_logs', 'metadata', inserted.metadata)
    expect(decoded).toEqual(ORIGINAL_METADATA)

    // It went through the chained path (entry_hash present) and encrypting
    // metadata did NOT disturb the chain: the hash input excludes metadata.
    expect(typeof inserted.entry_hash).toBe('string')

    // A second sealed entry chains from the first.
    await writeAuditLog({
      orgId: 'org-x',
      action: 'workflow.finish',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      metadata: { status: 'ok' },
    })
    expect(db.inserts[1].prev_hash).toBe(inserted.entry_hash)

    const result = await verifyAuditChain('org-x')
    expect(result.valid).toBe(true)
    expect(result.totalEntries).toBe(2)
  })

  it('plain-insert fallback also seals metadata (structural chain failure)', async () => {
    const db = installFakeAuditDb('old-db')

    await expect(
      writeAuditLog({
        orgId: 'org-x',
        action: 'a.fallback',
        resourceType: 'test',
        metadata: ORIGINAL_METADATA,
      }),
    ).resolves.toBeUndefined()

    // The event was persisted via the plain insert (no chain columns)...
    expect(db.inserts).toHaveLength(1)
    expect(db.inserts[0].entry_hash).toBeUndefined()
    // ...with the metadata SEALED.
    expect(isEncrypted(db.inserts[0].metadata)).toBe(true)
    expect(String(db.inserts[0].metadata)).toMatch(/^v1:/)
    expect(decodeSensitiveField('audit_logs', 'metadata', db.inserts[0].metadata)).toEqual(ORIGINAL_METADATA)
  })
})

describe('writeAuditLog — key unset keeps the write path byte-identical (plaintext passthrough)', () => {
  beforeEach(() => {
    delete process.env.DATA_ENCRYPTION_KEY
    __resetAuditChainStateForTests()
  })

  it('stores the metadata object unchanged when no key is configured', async () => {
    const db = installFakeAuditDb('chained')

    await writeAuditLog({
      orgId: 'org-x',
      action: 'a.plaintext',
      resourceType: 'test',
      metadata: ORIGINAL_METADATA,
    })

    expect(db.inserts).toHaveLength(1)
    const inserted = db.inserts[0]
    expect(isEncrypted(inserted.metadata)).toBe(false)
    expect(inserted.metadata).toEqual(ORIGINAL_METADATA)
    // Same object shape the pre-encryption writer produced.
    expect(inserted).toMatchObject({
      org_id: 'org-x',
      action: 'a.plaintext',
      resource_type: 'test',
      metadata: ORIGINAL_METADATA,
    })
  })
})
