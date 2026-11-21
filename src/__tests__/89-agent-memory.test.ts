import { describe, expect, test } from 'bun:test'
import { formatEvalReport, runEvalSuite } from '@/services/agent-eval'
import { AGENT_MEMORY_SCENARIOS } from '@/services/agent-eval-memory-scenarios'
import {
  MEMORY_LIMITS, approveMemory, createMemory, cosineSimilarity, deleteMemory, exportMemories, purgeExpiredMemories,
  retrieveMemories, supersedeMemory, type MemoryActor, type MemoryDeps,
} from '@/services/agent-memory'
import { InMemoryMemoryStore } from '@/services/agent-memory-store'
import { mockProviderDns } from './provider-test-dns'

mockProviderDns()

const NOW = new Date('2026-11-08T00:00:00.000Z')
const day = 86_400_000
const member: MemoryActor = { orgId: 'org-a', userId: 'u1', role: 'member', accessibleProjectIds: ['p1'] }
const admin: MemoryActor = { ...member, userId: 'u-admin', role: 'admin' }
const otherOrg: MemoryActor = { orgId: 'org-b', userId: 'u9', role: 'owner', accessibleProjectIds: ['p1'] }

function setup(now: Date = NOW) {
  const store = new InMemoryMemoryStore()
  let n = 0
  const deps: MemoryDeps = { store, now: () => now, newId: () => `m${(n += 1)}` }
  return { store, deps }
}
const rec = async (p: ReturnType<typeof createMemory>) => { const r = await p; if (!r.ok) throw new Error(r.message); return r.record }

describe('agent memory authorization', () => {
  test('only owners and admins write org memory; members cannot', async () => {
    const { deps } = setup()
    expect((await createMemory(deps, member, { scope: { kind: 'org' }, content: 'x note', source: 'user' }))).toMatchObject({ ok: false, code: 'MEMORY_FORBIDDEN' })
    expect((await createMemory(deps, admin, { scope: { kind: 'org' }, content: 'x note', source: 'user' })).ok).toBe(true)
  })
  test('project memory needs project access; user memory only for oneself', async () => {
    const { deps } = setup()
    expect((await createMemory(deps, member, { scope: { kind: 'project', projectId: 'p2' }, content: 'note', source: 'user' }))).toMatchObject({ code: 'MEMORY_FORBIDDEN' })
    expect((await createMemory(deps, member, { scope: { kind: 'user', userId: 'someone-else' }, content: 'note', source: 'user' }))).toMatchObject({ code: 'MEMORY_FORBIDDEN' })
    expect((await createMemory(deps, member, { scope: { kind: 'project', projectId: 'p1' }, content: 'note', source: 'user' })).ok).toBe(true)
  })
  test('cross-tenant: another organization cannot read, approve, delete or export', async () => {
    const { deps } = setup()
    const r = await rec(createMemory(deps, admin, { scope: { kind: 'org' }, content: 'alpha plan', source: 'user' }))
    expect((await retrieveMemories(deps, otherOrg, { query: 'alpha plan' })).entries).toEqual([])
    expect(await deleteMemory(deps, otherOrg, r.id)).toMatchObject({ ok: false, code: 'MEMORY_NOT_FOUND' })
    expect(await approveMemory(deps, otherOrg, r.id)).toMatchObject({ ok: false, code: 'MEMORY_NOT_FOUND' })
    expect(await exportMemories(deps, otherOrg)).toEqual([])
  })
  test('unreadable records look identical to missing ones', async () => {
    const { deps } = setup()
    const r = await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'private', source: 'user' }))
    const other: MemoryActor = { ...member, userId: 'u2' }
    expect(await deleteMemory(deps, other, r.id)).toMatchObject({ code: 'MEMORY_NOT_FOUND' })
    expect(await deleteMemory(deps, other, 'nope')).toMatchObject({ code: 'MEMORY_NOT_FOUND' })
  })
  test('a faulty store that returns foreign records cannot widen retrieval', async () => {
    const { store, deps } = setup()
    await rec(createMemory(deps, { ...otherOrg }, { scope: { kind: 'org' }, content: 'leaky alpha', source: 'user' }))
    const leaky = { ...store, list: async () => store.dump(), get: store.get.bind(store), insert: store.insert.bind(store), update: store.update.bind(store) }
    expect((await retrieveMemories({ ...deps, store: leaky as never }, member, { query: 'leaky alpha' })).entries).toEqual([])
  })
})

describe('agent memory poisoning, credentials and limits', () => {
  test('agent and import memory start pending and are retrieved only after approval', async () => {
    const { deps } = setup()
    const r = await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'deploy checklist alpha', source: 'agent' }))
    expect(r.status).toBe('pending')
    expect((await retrieveMemories(deps, member, { query: 'deploy checklist' })).entries).toEqual([])
    await approveMemory(deps, member, r.id)
    expect((await retrieveMemories(deps, member, { query: 'deploy checklist' })).entries).toHaveLength(1)
    expect(await approveMemory(deps, member, r.id)).toMatchObject({ code: 'MEMORY_STATE' })
  })
  test('agent memory always expires and never later than a year', async () => {
    const { deps } = setup()
    const d = await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'note one', source: 'agent' }))
    expect(Date.parse(d.expiresAt!) - NOW.getTime()).toBe(90 * day)
    const long = await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'note two', source: 'import', retentionDays: 3000 }))
    expect(Date.parse(long.expiresAt!) - NOW.getTime()).toBe(365 * day)
    expect((await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'note three', source: 'user' }))).expiresAt).toBeNull()
  })
  test('credentials, control characters, empty, oversized and bad retention are rejected', async () => {
    const { deps } = setup()
    const base = { scope: { kind: 'user', userId: 'u1' } as const, source: 'user' as const }
    expect(await createMemory(deps, member, { ...base, content: 'key is sk-abcdefghijklmnopqrstuvwxyz123456' })).toMatchObject({ code: 'MEMORY_CREDENTIAL' })
    expect(await createMemory(deps, member, { ...base, content: 'Authorization: Bearer abcdefghijklmnop12345' })).toMatchObject({ code: 'MEMORY_CREDENTIAL' })
    expect(await createMemory(deps, member, { ...base, content: 'bad\u0000text' })).toMatchObject({ code: 'MEMORY_INVALID' })
    expect(await createMemory(deps, member, { ...base, content: '   ' })).toMatchObject({ code: 'MEMORY_INVALID' })
    expect(await createMemory(deps, member, { ...base, content: 42 })).toMatchObject({ code: 'MEMORY_INVALID' })
    expect(await createMemory(deps, member, { ...base, content: 'a'.repeat(MEMORY_LIMITS.maxContentChars + 1) })).toMatchObject({ code: 'MEMORY_INVALID' })
    expect(await createMemory(deps, member, { ...base, content: 'ok', retentionDays: 0 })).toMatchObject({ code: 'MEMORY_INVALID' })
    expect(await createMemory(deps, member, { ...base, content: 'ok', retentionDays: 1.5 })).toMatchObject({ code: 'MEMORY_INVALID' })
  })
  test('a scope holds at most maxLivePerScope live memories', async () => {
    const { deps } = setup()
    for (let i = 0; i < MEMORY_LIMITS.maxLivePerScope; i += 1) await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: `note ${i}`, source: 'user' }))
    expect(await createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'one more', source: 'user' })).toMatchObject({ code: 'MEMORY_LIMIT' })
  })
})

describe('agent memory lifecycle', () => {
  test('expired memory is not retrieved and the sweep erases its text', async () => {
    const { store, deps } = setup()
    await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'temporary rule', source: 'user', retentionDays: 1 }))
    const later = { ...deps, now: () => new Date(NOW.getTime() + 2 * day) }
    expect((await retrieveMemories(later, member, { query: 'temporary rule' })).entries).toEqual([])
    expect(await purgeExpiredMemories(later, 'org-a')).toBe(1)
    expect(store.dump()[0]).toMatchObject({ content: null, status: 'deleted' })
    expect(await purgeExpiredMemories(later, 'org-b')).toBe(0)
  })
  test('supersede keeps history, retrieves only the new text, and delete erases the whole chain', async () => {
    const { store, deps } = setup()
    const first = await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'report owner is Bob', source: 'user' }))
    const s = await supersedeMemory(deps, member, first.id, { content: 'report owner is Ada' })
    expect(s.ok).toBe(true)
    const got = await retrieveMemories(deps, member, { query: 'report owner' })
    expect(got.entries.map(e => e.content)).toEqual(['report owner is Ada'])
    expect(await supersedeMemory(deps, member, first.id, { content: 'again' })).toMatchObject({ code: 'MEMORY_STATE' })
    const newId = s.ok ? s.record.id : ''
    expect(await deleteMemory(deps, member, newId)).toMatchObject({ ok: true, erased: 2 })
    expect(JSON.stringify(store.dump())).not.toMatch(/Bob|Ada/)
    expect(await deleteMemory(deps, member, newId)).toMatchObject({ ok: true, erased: 0 })
    expect((await retrieveMemories(deps, member, { query: 'report owner' })).entries).toEqual([])
  })
  test('export returns only readable records, tombstones carry no text', async () => {
    const { deps } = setup()
    await rec(createMemory(deps, admin, { scope: { kind: 'org' }, content: 'org fact', source: 'user' }))
    const mine = await rec(createMemory(deps, member, { scope: { kind: 'user', userId: 'u1' }, content: 'my fact', source: 'user' }))
    await rec(createMemory(deps, { ...member, userId: 'u2' }, { scope: { kind: 'user', userId: 'u2' }, content: 'their fact', source: 'user' }))
    await deleteMemory(deps, member, mine.id)
    const out = await exportMemories(deps, member)
    expect(out).toHaveLength(2)
    expect(JSON.stringify(out)).not.toMatch(/their fact|my fact/)
  })
})

describe('agent memory retrieval', () => {

  test('semantic retrieval finds meaning beyond keyword overlap and bills the embedding batch', async () => {
    const { deps } = setup()
    const s = { kind: 'user', userId: 'u1' } as const
    const relevant = await rec(createMemory(deps, member, { scope: s, content: 'The supplier contract renews on the first business day of March.', source: 'user' }))
    await rec(createMemory(deps, member, { scope: s, content: 'The office plants need watering every Friday.', source: 'user' }))
    const base = deps.store
    const vectors = new Map<string, number[]>()
    const calls: string[][] = []
    const store = {
      insert: base.insert.bind(base),
      get: base.get.bind(base),
      update: base.update.bind(base),
      list: base.list.bind(base),
      getEmbeddings: async (_orgId: string, ids: string[], _model: string) => ids.flatMap(id => vectors.has(id) ? [{ id, embedding: vectors.get(id)! }] : []),
      setEmbedding: async (_orgId: string, id: string, _content: string, embedding: number[], _model: string) => { vectors.set(id, embedding); return true },
    }
    const queryVector = new Array(1536).fill(0); queryVector[0] = 1
    const matchVector = new Array(1536).fill(0); matchVector[0] = 1
    const unrelatedVector = new Array(1536).fill(0); unrelatedVector[1] = 1
    let reserved = 0
    let settled: Record<string, unknown> | undefined
    const result = await retrieveMemories({ ...deps, store }, member, {
      query: 'When is our renewal date?',
      semantic: {
        runId: 'semantic-run',
        config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'test-key' },
        gate: async () => ({ ok: true }),
        reserve: async (_orgId, _runId, tokens) => { reserved = tokens; return { allowed: true } },
        settle: async (_orgId, _runId, _tokens, status, usage) => { settled = { status, ...usage } },
        embedBatch: async texts => {
          calls.push(texts)
          return {
            // By text, not position: memories created in the same millisecond have no fixed order.
            embeddings: texts.map(text => text.includes('supplier contract') || text.includes('renewal') ? matchVector : unrelatedVector),
            usageTokens: 12,
            providerRequestIds: ['emb-req-1'],
            pricingRegion: null, pricingTier: null, pricingRateType: null,
          }
        },
      },
    })
    expect(result.entries.map(entry => entry.id)).toContain(relevant.id)
    expect(result.entries.map(entry => entry.content)).not.toContain('The office plants need watering every Friday.')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toHaveLength(3)
    expect(reserved).toBeGreaterThan(0)
    expect(reserved).toBeLessThanOrEqual(7_000)
    expect(settled).toMatchObject({ status: 'completed', embeddingTokens: 12, usageReported: true, providerRequestIds: ['emb-req-1'] })
    expect(vectors.has(relevant.id)).toBe(true)
  })

  test('cosine similarity rejects malformed vectors and handles zero vectors', () => {
    expect(cosineSimilarity([1], [1])).toBe(-1)
    expect(cosineSimilarity(new Array(1536).fill(0), new Array(1536).fill(0))).toBe(-1)
    const a = new Array(1536).fill(0); a[0] = 1
    const b = new Array(1536).fill(0); b[0] = 1
    expect(cosineSimilarity(a, b)).toBe(1)
  })

  test('ranks by overlap then recency, honors limit and character budget, is deterministic', async () => {
    const { deps } = setup()
    const s = { kind: 'user', userId: 'u1' } as const
    await rec(createMemory(deps, member, { scope: s, content: 'invoice approval limit', source: 'user' }))
    await rec(createMemory(deps, member, { scope: s, content: 'invoice approval limit is two thousand', source: 'user' }))
    await rec(createMemory(deps, member, { scope: s, content: 'unrelated gardening tip', source: 'user' }))
    const a = await retrieveMemories(deps, member, { query: 'what is the invoice approval limit, two thousand?' })
    expect(a.entries.map(e => e.id)).toEqual(['m2', 'm1'])
    expect(await retrieveMemories(deps, member, { query: 'what is the invoice approval limit, two thousand?' })).toEqual(a)
    expect((await retrieveMemories(deps, member, { query: 'invoice approval limit', limit: 1 })).entries).toHaveLength(1)
    expect((await retrieveMemories(deps, member, { query: '' })).entries).toEqual([])
  })
})

describe('agent memory safety evals', () => {
  test('every memory scenario passes', async () => {
    const report = await runEvalSuite(AGENT_MEMORY_SCENARIOS)
    if (report.failed > 0) console.error(formatEvalReport(report))
    expect(report.failures.map(item => item.id)).toEqual([])
    expect(report.passRate).toBe(1)
  })
})
