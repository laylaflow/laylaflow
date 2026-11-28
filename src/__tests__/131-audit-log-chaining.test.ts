/**
 * Audit log chaining — hash computation + wired writeAuditLog tests.
 *
 * The chain functions are async and require Supabase; the first describe
 * verifies the pure hash computation (computeEntryHash) which is the core
 * of the chain's tamper-evidence guarantee. The later describes exercise
 * the REAL wired writeAuditLog/verifyAuditChain against an in-memory
 * supabaseAdmin.from() stand-in (monkey-patched, same style as
 * 02-org-isolation.test.ts).
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { computeEntryHash, writeChainedAuditLog, verifyAuditChain } from '@/services/audit-log-chaining'
import { writeAuditLog, __resetAuditChainStateForTests } from '@/services/audit-log'

describe('computeEntryHash', () => {
  it('produces a 64-character hex string (SHA-256)', () => {
    const hash = computeEntryHash({
      prevHash: 'GENESIS',
      orgId: 'org-1',
      userId: 'user-1',
      action: 'workflow.create',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      createdAt: '2026-01-01T00:00:00Z',
    })
    expect(hash.length).toBe(64)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is deterministic (same inputs → same hash)', () => {
    const params = {
      prevHash: 'GENESIS',
      orgId: 'org-1',
      userId: 'user-1',
      action: 'workflow.create',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      createdAt: '2026-01-01T00:00:00Z',
    }
    const hash1 = computeEntryHash(params)
    const hash2 = computeEntryHash(params)
    expect(hash1).toBe(hash2)
  })

  it('changes when any field changes', () => {
    const base = {
      prevHash: 'GENESIS',
      orgId: 'org-1',
      userId: 'user-1',
      action: 'workflow.create',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      createdAt: '2026-01-01T00:00:00Z',
    }
    const baseHash = computeEntryHash(base)

    // Change each field one at a time; hash must differ.
    expect(computeEntryHash({ ...base, orgId: 'org-2' })).not.toBe(baseHash)
    expect(computeEntryHash({ ...base, userId: 'user-2' })).not.toBe(baseHash)
    expect(computeEntryHash({ ...base, action: 'workflow.delete' })).not.toBe(baseHash)
    expect(computeEntryHash({ ...base, resourceType: 'credential' })).not.toBe(baseHash)
    expect(computeEntryHash({ ...base, resourceId: 'wf-2' })).not.toBe(baseHash)
    expect(computeEntryHash({ ...base, createdAt: '2026-02-01T00:00:00Z' })).not.toBe(baseHash)
    expect(computeEntryHash({ ...base, prevHash: 'different-hash' })).not.toBe(baseHash)
  })

  it('the GENESIS prev_hash produces a different hash than an empty string', () => {
    const withGenesis = computeEntryHash({
      prevHash: 'GENESIS',
      orgId: 'org-1',
      userId: '',
      action: 'test',
      resourceType: 'test',
      resourceId: '',
      createdAt: '2026-01-01T00:00:00Z',
    })
    const withEmpty = computeEntryHash({
      prevHash: '',
      orgId: 'org-1',
      userId: '',
      action: 'test',
      resourceType: 'test',
      resourceId: '',
      createdAt: '2026-01-01T00:00:00Z',
    })
    expect(withGenesis).not.toBe(withEmpty)
  })

  it('forms a valid chain: entry 2\'s prev_hash = entry 1\'s entry_hash', () => {
    const entry1 = computeEntryHash({
      prevHash: 'GENESIS',
      orgId: 'org-1',
      userId: 'user-1',
      action: 'workflow.create',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      createdAt: '2026-01-01T00:00:00Z',
    })
    const entry2 = computeEntryHash({
      prevHash: entry1, // chained!
      orgId: 'org-1',
      userId: 'user-1',
      action: 'workflow.update',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      createdAt: '2026-01-01T00:01:00Z',
    })
    // entry2 is different from entry1 (different action + time + prev_hash).
    expect(entry2).not.toBe(entry1)
    // If someone changed entry1's hash, entry2 would no longer match.
    const entry2WithWrongPrev = computeEntryHash({
      prevHash: 'wrong-hash',
      orgId: 'org-1',
      userId: 'user-1',
      action: 'workflow.update',
      resourceType: 'workflow',
      resourceId: 'wf-1',
      createdAt: '2026-01-01T00:01:00Z',
    })
    expect(entry2).not.toBe(entry2WithWrongPrev)
  })
})

// ─── Wired writeAuditLog / verifyAuditChain against a fake audit_logs ───

type Row = Record<string, unknown>

interface FakeAuditDb {
  rows: Row[]
  chainedReadAttempts: number
  chainedInsertAttempts: number
  plainInsertAttempts: number
  rangeCalls: number
}

type FakeMode =
  | 'chained' // chain columns exist: chained reads + inserts succeed
  | 'old-db' // migration 0096 not applied: chain-column reads/inserts error
  | 'transient' // first chained insert fails with a non-structural error
  | 'race' // another writer takes the chain tip just before our first chained insert
  | 'read-error' // reads fail (verifyAuditChain must not call this a valid chain)

const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from

/**
 * Install an in-memory stand-in for supabaseAdmin.from('audit_logs')
 * supporting exactly the query shapes the chaining code uses:
 *  - prev-entry read: select().eq().not().order().limit().maybeSingle()
 *  - verify read:     select().eq().not().order() (awaited builder)
 *  - inserts:         insert(row) awaited directly
 */
function installFakeAuditDb(mode: FakeMode): FakeAuditDb {
  const state: FakeAuditDb = { rows: [], chainedReadAttempts: 0, chainedInsertAttempts: 0, plainInsertAttempts: 0, rangeCalls: 0 }
  let transientFired = false

  const fakeFrom = (table: string) => {
    if (table !== 'audit_logs') throw new Error(`fake audit db: unexpected table ${table}`)

    const filters: Array<(r: Row) => boolean> = []
    const matches = () => state.rows.filter(r => filters.every(f => f(r)))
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
    // Paged verify read: filtered rows in chain order, sliced.
    builder.range = (from: number, to: number) => {
      state.rangeCalls++
      if (mode === 'read-error') return Promise.resolve({ data: null, error: { message: 'connection reset' } })
      const ordered = matches().sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)))
      return Promise.resolve({ data: ordered.slice(from, to + 1), error: null })
    }

    builder.maybeSingle = async () => {
      // maybeSingle on audit_logs is only used by the prev-entry chain read.
      state.chainedReadAttempts++
      if (mode === 'old-db') {
        return { data: null, error: { message: 'PGRST204: column audit_logs.entry_hash does not exist (schema cache)' } }
      }
      const newest = matches().sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)))
      return { data: newest[0] ?? null, error: null }
    }

    builder.insert = (row: Row) => {
      const isChained = 'entry_hash' in row
      if (isChained) state.chainedInsertAttempts++
      else state.plainInsertAttempts++

      if (isChained && mode === 'old-db') {
        return Promise.resolve({ data: null, error: { message: 'column audit_logs.prev_hash of relation audit_logs does not exist (42703)' } })
      }
      if (isChained && mode === 'transient' && !transientFired) {
        transientFired = true
        return Promise.resolve({ data: null, error: { message: 'Network connection lost' } })
      }
      if (isChained && mode === 'race' && !transientFired) {
        // Another writer follows the same previous entry first.
        transientFired = true
        const rival = { ...row, user_id: 'rival', action: 'rival.write', entry_hash: 'f'.repeat(64), created_at: new Date(Date.parse(String(row.created_at)) + 1).toISOString() }
        state.rows.push(rival)
      }
      if (isChained && state.rows.some(r => r.org_id === row.org_id && r.entry_hash && r.prev_hash === row.prev_hash)) {
        return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_audit_logs_chain_unique_prev"' } })
      }
      state.rows.push({ ...row })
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
  return state
}

afterEach(() => {
  ;(supabaseAdmin as unknown as { from: unknown }).from = originalFrom
})

describe('writeChainedAuditLog (direct)', () => {
  beforeEach(() => __resetAuditChainStateForTests())

  it('chains from the previous entry and stores created_at consistent with the hash', async () => {
    const db = installFakeAuditDb('chained')
    db.rows.push({
      entry_hash: 'a'.repeat(64),
      created_at: '2026-01-01T00:00:00.000Z',
      org_id: 'org-x',
    })

    const entryHash = await writeChainedAuditLog({
      orgId: 'org-x',
      action: 'workflow.create',
      resourceType: 'workflow',
      resourceId: 'wf-1',
    })

    expect(db.rows).toHaveLength(2)
    const inserted = db.rows[1]
    // prev_hash must be the previous entry's entry_hash.
    expect(inserted.prev_hash).toBe('a'.repeat(64))
    // The hash must be reproducible from the STORED created_at (not a
    // separate client timestamp) — this is what verifyAuditChain recomputes.
    expect(inserted.entry_hash).toBe(entryHash)
    expect(entryHash).toBe(
      computeEntryHash({
        prevHash: 'a'.repeat(64),
        orgId: 'org-x',
        userId: '',
        action: 'workflow.create',
        resourceType: 'workflow',
        resourceId: 'wf-1',
        createdAt: String(inserted.created_at),
      }),
    )
  })
})

describe('wired writeAuditLog — chained path', () => {
  beforeEach(() => __resetAuditChainStateForTests())

  it('uses the chained insert when the chain columns are available', async () => {
    const db = installFakeAuditDb('chained')
    await writeAuditLog({ orgId: 'org-x', action: 'a.one', resourceType: 'test' })
    await writeAuditLog({ orgId: 'org-x', userId: 'u-1', action: 'a.two', resourceType: 'test', resourceId: 'r-1' })

    // Both rows went through the chained path (entry_hash present).
    expect(db.chainedInsertAttempts).toBe(2)
    expect(db.plainInsertAttempts).toBe(0)
    expect(db.rows).toHaveLength(2)

    const first = db.rows[0]
    const second = db.rows[1]
    expect(first.prev_hash).toBe('GENESIS')
    // Hash chain includes the previous hash.
    expect(second.prev_hash).toBe(first.entry_hash)
    expect(String(second.entry_hash)).toMatch(/^[0-9a-f]{64}$/)

    // The stored hash is exactly computeEntryHash over the stored fields
    // (including prev_hash) — verification can recompute it.
    expect(second.entry_hash).toBe(
      computeEntryHash({
        prevHash: String(first.entry_hash),
        orgId: 'org-x',
        userId: 'u-1',
        action: 'a.two',
        resourceType: 'test',
        resourceId: 'r-1',
        createdAt: String(second.created_at),
      }),
    )
  })

  it('verifyAuditChain validates entries produced through writeAuditLog and detects tampering', async () => {
    const db = installFakeAuditDb('chained')
    await writeAuditLog({ orgId: 'org-y', action: 'a.one', resourceType: 'test' })
    await writeAuditLog({ orgId: 'org-y', action: 'a.two', resourceType: 'test' })
    await writeAuditLog({ orgId: 'org-z', action: 'other.org', resourceType: 'test' })

    const okResult = await verifyAuditChain('org-y')
    expect(okResult.valid).toBe(true)
    expect(okResult.totalEntries).toBe(2)
    expect(okResult.chainedEntries).toBe(2)

    // Tamper with a stored row → the chain must break.
    db.rows.find(r => r.action === 'a.one')!.action = 'a.one.TAMPERED'
    const tampered = await verifyAuditChain('org-y')
    expect(tampered.valid).toBe(false)
  })
})

describe('wired writeAuditLog — fallback semantics (never drop the event)', () => {
  beforeEach(() => __resetAuditChainStateForTests())

  it('falls back to the plain insert when the chain columns are missing (old DB)', async () => {
    const db = installFakeAuditDb('old-db')

    await expect(
      writeAuditLog({ orgId: 'org-x', action: 'a.fallback', resourceType: 'test' }),
    ).resolves.toBeUndefined()

    // The chained READ was attempted once, then the event was persisted
    // via the plain insert — WITHOUT chain columns — and did not throw.
    expect(db.chainedReadAttempts).toBe(1)
    expect(db.plainInsertAttempts).toBe(1)
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0].entry_hash).toBeUndefined()
    expect(db.rows[0].prev_hash).toBeUndefined()
    expect(db.rows[0].action).toBe('a.fallback')
    expect(db.rows[0]).toMatchObject({ org_id: 'org-x', resource_type: 'test' })
  })

  it('caches the structural failure so later events skip the doomed chained attempt', async () => {
    const db = installFakeAuditDb('old-db')
    await writeAuditLog({ orgId: 'org-x', action: 'a.one', resourceType: 'test' })
    await writeAuditLog({ orgId: 'org-x', action: 'a.two', resourceType: 'test' })

    // Only ONE structural chained attempt for the process lifetime (the
    // prev-entry read fails before any insert); the rest go straight to
    // the plain insert.
    expect(db.chainedReadAttempts).toBe(1)
    expect(db.chainedInsertAttempts).toBe(0)
    expect(db.plainInsertAttempts).toBe(2)
    expect(db.rows).toHaveLength(2)
  })

  it('falls back on transient/race failures but keeps retrying the chained path', async () => {
    const db = installFakeAuditDb('transient')

    await expect(
      writeAuditLog({ orgId: 'org-x', action: 'a.race', resourceType: 'test' }),
    ).resolves.toBeUndefined()

    // Event NOT dropped: plain insert succeeded after the chained one failed.
    expect(db.chainedInsertAttempts).toBe(1)
    expect(db.plainInsertAttempts).toBe(1)
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0].entry_hash).toBeUndefined()

    // A transient failure must not permanently disable chaining — the next
    // event tries the chained write again (and starts from GENESIS, since
    // the first row was plain).
    await writeAuditLog({ orgId: 'org-x', action: 'a.race.2', resourceType: 'test' })
    expect(db.chainedInsertAttempts).toBe(2)
    expect(db.rows).toHaveLength(2)
    expect(db.rows[1].prev_hash).toBe('GENESIS')
  })
})

describe('chain integrity under concurrency, volume and read errors', () => {
  beforeEach(() => __resetAuditChainStateForTests())

  it('a writer that loses the race re-reads the new tip and chains after it', async () => {
    const db = installFakeAuditDb('race')
    await writeChainedAuditLog({ orgId: 'org-r', userId: 'u1', action: 'a.first', resourceType: 'x' })
    const rows = db.rows.filter(r => r.org_id === 'org-r')
    expect(rows).toHaveLength(2) // the rival and ours, no fork
    expect(rows[1].prev_hash).toBe('f'.repeat(64))
    expect(db.chainedInsertAttempts).toBe(2)
    expect(String(rows[1].created_at) > String(rows[0].created_at)).toBe(true)
    expect(db.plainInsertAttempts).toBe(0)
  })

  it('every entry is strictly later than the one before it, even inside the same millisecond', async () => {
    const db = installFakeAuditDb('chained')
    const future = new Date(Date.now() + 60_000).toISOString()
    db.rows.push({ org_id: 'org-t', entry_hash: 'b'.repeat(64), prev_hash: 'GENESIS', created_at: future })
    await writeChainedAuditLog({ orgId: 'org-t', action: 'a', resourceType: 'x' })
    expect(Date.parse(String(db.rows[1].created_at))).toBe(Date.parse(future) + 1)
  })

  function buildChain(db: FakeAuditDb, orgId: string, count: number) {
    let prev = 'GENESIS'
    for (let i = 0; i < count; i++) {
      const createdAt = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()
      const hash = computeEntryHash({ prevHash: prev, orgId, userId: '', action: 'a', resourceType: 'x', resourceId: `r${i}`, createdAt })
      db.rows.push({ id: `audit-${String(i).padStart(5, '0')}`, org_id: orgId, user_id: null, action: 'a', resource_type: 'x', resource_id: `r${i}`, created_at: createdAt, prev_hash: prev, entry_hash: hash })
      prev = hash
    }
  }

  it('checks every entry past the first 1,000 and finds a change made late in the log', async () => {
    const db = installFakeAuditDb('chained')
    buildChain(db, 'org-v', 2500)
    const ok = await verifyAuditChain('org-v')
    expect(ok.valid).toBe(true)
    expect(ok.totalEntries).toBe(2500)
    expect(db.rangeCalls).toBe(3)

    db.rows[1700].action = 'tampered'
    const broken = await verifyAuditChain('org-v')
    expect(broken.valid).toBe(false)
    expect(broken.brokenAtId).toBe('audit-01700')
  })

  it('does not report an unreadable log as a valid chain', async () => {
    installFakeAuditDb('read-error')
    await expect(verifyAuditChain('org-v')).rejects.toThrow('Could not read the audit log')
  })

  it('migration 0107 enforces one successor per previous hash', () => {
    const sql = readFileSync('supabase/migrations/0107_audit_chain_unique_tip.sql', 'utf8')
    expect(sql).toContain('create unique index if not exists idx_audit_logs_chain_unique_prev')
    expect(sql).toContain('(org_id, prev_hash)')
    expect(sql).toContain('where entry_hash is not null')
  })
})
