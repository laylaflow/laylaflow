import crypto from 'node:crypto'
import { describe, expect, it } from 'bun:test'
import type { MemoryActor, MemoryRecord } from '@/services/agent-memory'

// This pure helper does not connect to Supabase, but its authorization module
// imports the server client. Supply inert local settings before dynamic import.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'memory-test-placeholder'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'memory-test-placeholder'

const { AgentResumeAuthorizationError, buildDurableMemoryContext } = await import('@/services/agent-orchestration-authorization')

const actor: MemoryActor = {
  orgId: 'org-1',
  userId: 'user-1',
  role: 'member',
  accessibleProjectIds: ['project-1'],
}

function record(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: 'memory-1',
    orgId: 'org-1',
    scope: { kind: 'project', projectId: 'project-1' },
    kind: 'fact',
    content: 'The approved service window is 09:00–17:00.',
    source: 'user',
    createdBy: 'user-1',
    sourceRunId: null,
    status: 'active',
    createdAt: '2026-11-19T10:00:00.000Z',
    expiresAt: null,
    approvedBy: 'user-1',
    approvedAt: '2026-11-19T10:00:00.000Z',
    supersedesId: null,
    supersededById: null,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  }
}

function fingerprint(value: MemoryRecord): string {
  const serialized = [{
    id: value.id,
    scope: 'project:project-1',
    kind: value.kind,
    content: value.content,
    source: value.source,
    saved_at: value.createdAt,
  }]
  return crypto.createHash('sha256').update(JSON.stringify(serialized)).digest('hex')
}

describe('durable agent memory revalidation', () => {
  it('restores only exact active rows currently readable by the actor', () => {
    const row = record()
    expect(buildDurableMemoryContext({
      memoryIds: [row.id],
      memoryContentHash: fingerprint(row),
      actor,
      records: [row],
    })).toEqual({
      retrieved_memory: [{
        id: row.id,
        scope: 'project:project-1',
        kind: row.kind,
        content: row.content,
        source: row.source,
        saved_at: row.createdAt,
      }],
    })
  })

  it('returns no prompt context when the selected retrieval set was empty', () => {
    expect(buildDurableMemoryContext({
      memoryIds: [],
      memoryContentHash: crypto.createHash('sha256').update('[]').digest('hex'),
      actor,
      records: [],
    })).toBeNull()
  })

  it('fails closed when a note was deleted, superseded, expired or made unreadable', () => {
    const cases: Array<Partial<MemoryRecord>> = [
      { status: 'deleted', content: null },
      { status: 'superseded' },
      { expiresAt: '2026-11-19T00:00:00.000Z' },
      { scope: { kind: 'user', userId: 'another-user' } },
      { orgId: 'another-org' },
    ]
    for (const patch of cases) {
      const row = record(patch)
      expect(() => buildDurableMemoryContext({
        memoryIds: [row.id],
        memoryContentHash: fingerprint(record()),
        actor,
        records: [row],
        now: Date.parse('2026-11-20T00:00:00.000Z'),
      })).toThrow(AgentResumeAuthorizationError)
    }
  })

  it('refuses changed memory content instead of replaying stale text', () => {
    const original = record()
    const corrected = record({ content: 'The approved service window is 10:00–18:00.' })
    expect(() => buildDurableMemoryContext({
      memoryIds: [original.id],
      memoryContentHash: fingerprint(original),
      actor,
      records: [corrected],
    })).toThrow('AGENT_RESUME_MEMORY_CHANGED')
  })

  it('rejects mismatched ids, duplicate ids and unbounded retrieval sets', () => {
    const row = record()
    const hash = fingerprint(row)
    expect(() => buildDurableMemoryContext({
      memoryIds: ['different-id'], memoryContentHash: hash, actor, records: [row],
    })).toThrow('AGENT_RESUME_MEMORY_REVOKED')
    expect(() => buildDurableMemoryContext({
      memoryIds: [row.id, row.id], memoryContentHash: hash, actor, records: [row, row],
    })).toThrow('AGENT_RESUME_MEMORY_SNAPSHOT_UNSAFE')
    expect(() => buildDurableMemoryContext({
      memoryIds: Array.from({ length: 9 }, (_, i) => `memory-${i}`),
      memoryContentHash: hash, actor, records: [],
    })).toThrow('AGENT_RESUME_MEMORY_SNAPSHOT_UNSAFE')
  })
})
