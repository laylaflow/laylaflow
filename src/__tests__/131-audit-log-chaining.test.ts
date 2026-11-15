/**
 * Audit log chaining — hash computation tests.
 *
 * The chain functions are async and require Supabase; these tests
 * verify the pure hash computation (computeEntryHash) which is the
 * core of the chain's tamper-evidence guarantee.
 */

import { describe, it, expect } from 'bun:test'
import { computeEntryHash } from '@/services/audit-log-chaining'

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
