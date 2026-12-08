import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { fuseRankedResults, hybridSearch, keywordSearch, keywordTermsFrom } from '@/services/rag-service'

// Stub the real client's `rpc` and put it back afterwards (a module mock would leak into later test files).
type RpcCall = { fn: string; args: Record<string, unknown> }
let rpcCalls: RpcCall[] = []
let vectorRows: unknown[] = []
let keywordRows: unknown[] = []
let keywordFails = false
let vectorFails = false
const originalRpc = (supabaseAdmin as any).rpc
beforeAll(() => {
  (supabaseAdmin as any).rpc = (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args })
    if (fn === 'keyword_search_knowledge_base') return Promise.resolve(keywordFails ? { data: null, error: { message: 'function does not exist' } } : { data: keywordRows, error: null })
    return Promise.resolve(vectorFails ? { data: null, error: { message: 'down' } } : { data: vectorRows, error: null })
  }
})
afterAll(() => { (supabaseAdmin as any).rpc = originalRpc })
beforeEach(() => { rpcCalls = []; vectorRows = []; keywordRows = []; keywordFails = false; vectorFails = false })

const embedding = new Array(1536).fill(0.01)
const hit = (source: string, content = `text of ${source}`, score = 0.9) => ({ source, content, score })

describe('keyword terms', () => {
  test('drops filler words and keeps codes, names and numbers', () => {
    expect(keywordTermsFrom('What is the internal reference code in the refund policy?')).toEqual(['internal', 'reference', 'code', 'refund', 'policy'])
    expect(keywordTermsFrom('Where is invoice INV-2041 for Acme?')).toEqual(['invoice', 'inv-2041', 'acme'])
  })
  test('keeps short codes that contain a digit and drops short plain words', () => {
    expect(keywordTermsFrom('is P7 ok to go')).toEqual(['p7'])
  })
  test('removes duplicates, works for other scripts, and caps the count', () => {
    expect(keywordTermsFrom('refund Refund REFUND')).toEqual(['refund'])
    expect(keywordTermsFrom('política de reembolso')).toEqual(['política', 'reembolso'])
    const many = Array.from({ length: 80 }, (_, i) => `word${i}x`).join(' ')
    expect(keywordTermsFrom(many)).toHaveLength(32)
  })
  test('nothing searchable gives no terms', () => {
    expect(keywordTermsFrom('')).toEqual([])
    expect(keywordTermsFrom('?! -- ...')).toEqual([])
    expect(keywordTermsFrom(undefined as unknown as string)).toEqual([])
  })
})

describe('rank fusion', () => {
  test('a passage both searches found outranks one only a single search found', () => {
    const fused = fuseRankedResults([hit('a'), hit('b')], [hit('b'), hit('c')], 5)
    expect(fused.map(r => r.source)).toEqual(['b', 'a', 'c'])
    expect(fused[0].matchedBy).toBe('both')
    expect(fused[1].matchedBy).toBe('vector')
    expect(fused[2].matchedBy).toBe('keyword')
  })
  test('first in both lists scores 1 and every score stays between 0 and 1', () => {
    const fused = fuseRankedResults([hit('a'), hit('b')], [hit('a'), hit('c')], 5)
    expect(fused[0].score).toBe(1)
    for (const r of fused) { expect(r.score).toBeGreaterThan(0); expect(r.score).toBeLessThanOrEqual(1) }
  })
  test('the same text from different sources stays separate, the same passage twice merges, and the limit applies', () => {
    const fused = fuseRankedResults([hit('a', 'same'), hit('b', 'same')], [hit('a', 'same')], 5)
    expect(fused).toHaveLength(2)
    expect(fuseRankedResults([hit('a'), hit('b'), hit('c')], [], 2)).toHaveLength(2)
    expect(fuseRankedResults([], [], 5)).toEqual([])
  })
})

describe('hybrid search', () => {
  test('finds an exact code that vector search missed', async () => {
    vectorRows = [hit('shipping.txt')]
    keywordRows = [hit('refund.txt', 'Internal reference code is ZEBRA-7Q2')]
    const results = await hybridSearch('p1', 'what is code ZEBRA-7Q2', embedding, 5, 0.5)
    expect(results.map(r => r.source).sort()).toEqual(['refund.txt', 'shipping.txt'])
    expect(results.find(r => r.source === 'refund.txt')?.matchedBy).toBe('keyword')
  })
  test('sends cleaned terms and the project, and keeps the vector similarity floor', async () => {
    await hybridSearch('p1', 'What is the refund policy?', embedding, 5, 0.6, ['policy'])
    const keyword = rpcCalls.find(c => c.fn === 'keyword_search_knowledge_base')!
    expect(keyword.args).toMatchObject({ p_project_id: 'p1', p_terms: ['refund', 'policy'], p_required_tags: ['policy'] })
    const vector = rpcCalls.find(c => c.fn !== 'keyword_search_knowledge_base')!
    expect(vector.args).toMatchObject({ p_project_id: 'p1', p_min_score: 0.6 })
  })
  test('keyword search failure falls back to vector results instead of failing', async () => {
    keywordFails = true
    vectorRows = [hit('a'), hit('b')]
    const results = await hybridSearch('p1', 'refund', embedding, 5, 0.5)
    expect(results.map(r => r.source)).toEqual(['a', 'b'])
  })
  test('vector search failure still fails the search', async () => {
    vectorFails = true
    await expect(hybridSearch('p1', 'refund', embedding, 5, 0.5)).rejects.toThrow('vector search failed')
  })
  test('a question with nothing searchable skips the keyword call', async () => {
    vectorRows = [hit('a')]
    await hybridSearch('p1', '?!', embedding, 5, 0.5)
    expect(rpcCalls.some(c => c.fn === 'keyword_search_knowledge_base')).toBe(false)
  })
  test('keywordSearch reports a database error', async () => {
    keywordFails = true
    await expect(keywordSearch('p1', 'refund')).rejects.toThrow('keyword search failed')
  })
})

describe('wiring and migration', () => {
  test('the answer pipeline uses hybrid search', () => {
    const source = fs.readFileSync('src/services/ai-orchestrator.ts', 'utf8')
    expect(source).toContain('hybridSearch(projectId, query, queryEmbedding, topK, minScore, tags)')
    expect(source).not.toContain('await vectorSearch(')
  })
  test('migration 0243 adds the index, the guarded function and a rollback note', () => {
    const sql = fs.readFileSync('supabase/migrations/0243_knowledge_base_keyword_search.sql', 'utf8')
    expect(sql).toContain('using gin (content_tsv)')
    expect(sql).toContain("auth.role() = 'service_role'")
    expect(sql).toContain("coalesce(kb.metadata->'tags'")
    expect(sql).toMatch(/revoke all on function public\.keyword_search_knowledge_base\([^)]*\) from public, anon, authenticated;/)
    expect(sql).toMatch(/grant execute on function public\.keyword_search_knowledge_base\([^)]*\) to service_role;/)
    expect(sql).toMatch(/Rollback:/)
  })
})
