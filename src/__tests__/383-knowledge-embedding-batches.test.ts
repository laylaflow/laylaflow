import { beforeEach, describe, expect, mock, test } from 'bun:test'

const batches: string[][] = []
let reply: (texts: string[]) => any
const vector = () => new Array(1536).fill(0.01)

mock.module('@/lib/db', () => ({
  TABLES: { knowledge_base: 'knowledge_base' },
  supabaseAdmin: { from: () => ({ insert: (rows: unknown[]) => ({ select: () => Promise.resolve({ data: rows, error: null }) }) }) },
}))
mock.module('@/services/ai-orchestrator', () => ({ buildServerAiConfig: () => ({ provider: 'openai', apiKey: 'k', model: 'm' }) }))
mock.module('@/services/rag-service', () => ({
  embedTextsWithUsage: async (texts: string[]) => { batches.push(texts); return reply(texts) },
}))
process.env.OPENAI_API_KEY = 'test'
const { ingestKnowledgeBaseDocument, EMBEDDING_BATCH_SIZE } = await import('@/services/knowledge-base-ingestion')

const ok = (texts: string[], extra: Record<string, unknown> = {}) => ({
  embeddings: texts.map(vector), usageTokens: texts.length * 10, providerRequestIds: ['r'], pricingRegion: null, pricingTier: null, pricingRateType: null, ...extra,
})
const doc = (chars: number) => 'word '.repeat(Math.ceil(chars / 5)).slice(0, chars)
const run = (content: string) => ingestKnowledgeBaseDocument({ projectId: 'p', source: 'upload', sourcePath: 'a.txt', content })

beforeEach(() => { batches.length = 0; reply = ok })

describe('embedding batches', () => {
  test('a short document is one provider request, not one per chunk', async () => {
    const out = await run(doc(9_000))
    expect(batches.length).toBe(1)
    expect(out.rows.length).toBe(batches[0].length)
    expect(out.usageTokens).toBe(batches[0].length * 10)
  })
  test('a maximum size document needs a handful of requests at most, and every chunk is embedded once in order', async () => {
    const content = doc(200_000)
    const out = await run(content)
    const sent = batches.flat()
    expect(batches.every((b) => b.length <= EMBEDDING_BATCH_SIZE)).toBe(true)
    expect(batches.length).toBeLessThanOrEqual(2)
    expect(out.rows.map((r: any) => r.content)).toEqual(sent)
    expect(out.rows.map((r: any) => r.chunk_index)).toEqual(sent.map((_, i) => i))
  })
  test('usage and request ids add up across batches', async () => {
    const out = await run(doc(200_000))
    expect(out.usageReported).toBe(true)
    expect(out.usageTokens).toBe(batches.flat().length * 10)
    expect(out.providerRequestIds).toEqual(['r'])
  })
  test('one batch without reported usage makes the whole document unreported, so the reservation is charged', async () => {
    reply = (texts) => ok(texts, batches.length === 2 ? { usageTokens: null } : {})
    const out = await run(doc(200_000))
    expect(batches.length).toBe(2)
    expect(out.usageReported).toBe(false)
    expect(out.usageTokens).toBeNull()
  })
  test('mixed pricing scope across batches is treated as unreported', async () => {
    reply = (texts) => ok(texts, { pricingTier: batches.length === 1 ? 'standard' : 'priority' })
    const out = await run(doc(200_000))
    expect(out.usageReported).toBe(false)
  })
  test('a wrong vector size or a short reply fails the document and stores nothing', async () => {
    reply = (texts) => ({ ...ok(texts), embeddings: texts.map(() => [1, 2, 3]) })
    await expect(run(doc(9_000))).rejects.toThrow('invalid vector dimension')
    reply = (texts) => ({ ...ok(texts), embeddings: texts.slice(1).map(vector) })
    await expect(run(doc(9_000))).rejects.toThrow('invalid vector dimension')
  })
  test('a provider failure on a later batch fails the whole document', async () => {
    reply = (texts) => { if (batches.length === 2) throw new Error('Embedding provider returned HTTP 500'); return ok(texts) }
    await expect(run(doc(200_000))).rejects.toThrow('HTTP 500')
  })
})
