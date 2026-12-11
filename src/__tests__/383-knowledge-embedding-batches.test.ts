import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { EMBEDDING_BATCH_SIZE, ingestKnowledgeBaseDocument } from '@/services/knowledge-base-ingestion'
import { isProviderApiPath } from './provider-test-dns'

// Real ingestion and embedding code. Only the two outside edges are stubbed (the database client and fetch),
// and both are put back afterwards, so nothing leaks into other test files.
type Reply = { tokensPerText: number | null; tier?: (call: number) => string | undefined; fail?: (call: number) => boolean; shortBy?: number; dims?: number }
let calls: string[][] = []
let reply: Reply
const original = { from: (supabaseAdmin as any).from, fetch: globalThis.fetch, key: process.env.OPENAI_API_KEY }

beforeAll(() => {
  process.env.OPENAI_API_KEY = 'sk-test'
  ;(supabaseAdmin as any).from = () => ({ insert: (rows: unknown[]) => ({ select: () => Promise.resolve({ data: rows, error: null }) }) })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(String(input), '/v1/embeddings')) return original.fetch(input, init)
    const texts = ([] as string[]).concat(JSON.parse(String(init?.body)).input)
    calls.push(texts)
    const n = calls.length
    if (reply.fail?.(n)) return new Response('{}', { status: 500 })
    const data = texts.slice(reply.shortBy ?? 0).map((_, index) => ({ index, embedding: new Array(reply.dims ?? 1536).fill(0.01) }))
    const usage = reply.tokensPerText === null ? {} : { total_tokens: texts.length * reply.tokensPerText }
    const tier = reply.tier?.(n)
    return new Response(JSON.stringify({ id: `req-${n}`, data, usage, ...(tier ? { service_tier: tier } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original.from
  globalThis.fetch = original.fetch
  if (original.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = original.key
})
beforeEach(() => { calls = []; reply = { tokensPerText: 10 } })

const doc = (chars: number) => 'word '.repeat(Math.ceil(chars / 5)).slice(0, chars)
const run = (content: string) => ingestKnowledgeBaseDocument({ projectId: 'p', source: 'upload', sourcePath: 'a.txt', content, apiKey: 'sk-test', embeddingModel: 'text-embedding-3-small' })

describe('embedding batches', () => {
  test('a short document is one provider request, not one per chunk', async () => {
    const out = await run(doc(9_000))
    expect(calls.length).toBe(1)
    expect(out.rows.length).toBe(calls[0].length)
    expect(out.usageTokens).toBe(calls[0].length * 10)
  })
  test('a maximum size document needs a handful of requests at most, and every chunk is embedded once in order', async () => {
    const out = await run(doc(200_000))
    const sent = calls.flat()
    expect(calls.every((b) => b.length <= EMBEDDING_BATCH_SIZE)).toBe(true)
    expect(calls.length).toBeLessThanOrEqual(2)
    expect(out.rows.map((r: any) => r.content)).toEqual(sent)
    expect(out.rows.map((r: any) => r.chunk_index)).toEqual(sent.map((_, i) => i))
  })
  test('usage and request ids add up across batches', async () => {
    const out = await run(doc(200_000))
    expect(calls.length).toBe(2)
    expect(out.usageReported).toBe(true)
    expect(out.usageTokens).toBe(calls.flat().length * 10)
    expect([...out.providerRequestIds].sort()).toEqual(['req-1', 'req-2'])
  })
  test('usage missing from the provider makes the whole document unreported, so the reservation is charged', async () => {
    reply = { tokensPerText: null }
    const out = await run(doc(200_000))
    expect(out.usageReported).toBe(false)
    expect(out.usageTokens).toBeNull()
  })
  test('mixed pricing scope across batches is treated as unreported', async () => {
    reply = { tokensPerText: 10, tier: (n) => (n === 1 ? 'default' : 'priority') }
    const out = await run(doc(200_000))
    expect(calls.length).toBe(2)
    expect(out.usageReported).toBe(false)
  })
  test('a wrong vector size or a short reply fails the document and stores nothing', async () => {
    reply = { tokensPerText: 10, dims: 3 }
    await expect(run(doc(9_000))).rejects.toThrow()
    reply = { tokensPerText: 10, shortBy: 1 }
    await expect(run(doc(9_000))).rejects.toThrow()
  })
  test('a provider failure on a later batch fails the whole document', async () => {
    reply = { tokensPerText: 10, fail: (n) => n === 2 }
    await expect(run(doc(200_000))).rejects.toThrow('HTTP 500')
  })
})
