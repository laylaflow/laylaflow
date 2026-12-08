import { KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS } from './ai-model-catalog'
import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { safeFetch } from '@/lib/safe-fetch'
import { assertLoopbackHttpUrl, assertSafeOutboundUrl } from '@/lib/url-safety'
import type { LLMConfig } from './ai-orchestrator'


const MAX_PROVIDER_RESPONSE_BYTES = 2 * 1024 * 1024

async function readBoundedJson(response: Response): Promise<Record<string, unknown>> {
  const contentLength = Number(response.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_PROVIDER_RESPONSE_BYTES) throw new Error('Embedding provider response exceeds the 2 MiB limit')
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > MAX_PROVIDER_RESPONSE_BYTES) throw new Error('Embedding provider response exceeds the 2 MiB limit')
    return JSON.parse(text) as Record<string, unknown>
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_PROVIDER_RESPONSE_BYTES) {
        await reader.cancel('Embedding response exceeds size limit').catch(() => undefined)
        throw new Error('Embedding provider response exceeds the 2 MiB limit')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
}

function readEmbeddingPricingDimension(...values: unknown[]): string | null | undefined {
  const supplied=values.filter(value=>value!==undefined&&value!==null&&value!=='')
  if(!supplied.length)return null
  const normalized=supplied.map(value=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=80&&!/[\u0000-\u001f\u007f]/.test(value)?value.trim():undefined)
  if(normalized.some(value=>value===undefined)||new Set(normalized).size>1)return undefined
  return normalized[0]??null
}

export class InvalidEmbeddingVectorError extends Error {
  readonly code = 'AI_EMBEDDING_VECTOR_INVALID'
  constructor() {
    super(`Embedding provider must return exactly ${KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS} finite vector dimensions`)
    this.name = 'InvalidEmbeddingVectorError'
  }
}

function assertKnowledgeBaseEmbedding(value: unknown): asserts value is number[] {
  if (!Array.isArray(value) || value.length !== KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS || value.some(item => typeof item !== 'number' || !Number.isFinite(item))) {
    throw new InvalidEmbeddingVectorError()
  }
}

export interface EmbeddingBatchResult {
  embeddings: number[][]
  usageTokens: number | null
  providerRequestIds: string[]
  pricingRegion: string | null
  pricingTier: string | null
  pricingRateType: string | null
}

/** Batch embeddings in one provider request; indices are validated to prevent reordered or missing vectors. */
export async function embedTextsWithUsage(texts: string[], config: LLMConfig, options: { maxTextChars?: number } = {}): Promise<EmbeddingBatchResult> {
  // Memory retrieval batches short notes, so the default cap is tight. Knowledge-base chunks (4,000 characters) and RAG
  // queries go through embedTextWithUsage, which passes a wider cap; the provider still enforces its own token limit.
  const maxTextChars = options.maxTextChars ?? 2_000
  if (!Array.isArray(texts) || texts.length < 1 || texts.length > 101 || texts.some(text => typeof text !== 'string' || text.length > maxTextChars)) {
    throw new Error(`Embedding batch must contain 1–101 texts, each at most ${maxTextChars.toLocaleString('en-US')} characters`)
  }
  const provider = config.provider
  if (provider !== 'openai' && provider !== 'local') throw new Error(`Embeddings are not supported for provider: ${provider}`)
  const url = provider === 'local'
    ? `${assertLoopbackHttpUrl(String(config.baseUrl || '')).toString().replace(/\/+$/, '')}/embeddings`
    : 'https://api.openai.com/v1/embeddings'
  assertSafeOutboundUrl(url, { allowPrivate: provider === 'local', allowHttp: provider === 'local' })
  let response: Response
  try {
    response = await safeFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ input: texts, model: config.embeddingModel || 'text-embedding-3-small' }),
      signal: AbortSignal.timeout(30_000),
      redirect: 'manual',
    }, { allowPrivate: provider === 'local', allowHttp: provider === 'local' })
  } catch {
    const failure = new Error('Embedding provider response was not received') as Error & { status: null; outcomeUnknown: true }
    failure.name = 'EmbeddingProviderOutcomeUnknownError'
    failure.status = null
    failure.outcomeUnknown = true
    throw failure
  }
  if (response.status >= 300 && response.status < 400) throw new Error('Embedding provider redirects are not followed for authenticated requests')
  if (!response.ok) {
    const failure = new Error(`Embedding provider returned HTTP ${response.status}`) as Error & { status: number; outcomeUnknown: boolean }
    failure.name = 'EmbeddingProviderError'
    failure.status = response.status
    failure.outcomeUnknown = response.status >= 500 || response.status === 408
    throw failure
  }
  let data: Record<string, unknown>
  try { data = await readBoundedJson(response) } catch {
    const failure = new Error('Embedding provider responded but its usage/vector payload could not be read') as Error & { status: number; outcomeUnknown: true }
    failure.name = 'EmbeddingProviderOutcomeUnknownError'
    failure.status = response.status
    failure.outcomeUnknown = true
    throw failure
  }
  const rawItems = Array.isArray(data.data) ? data.data as Array<Record<string, unknown>> : []
  if (rawItems.length !== texts.length) throw new InvalidEmbeddingVectorError()
  const embeddings = new Array<number[]>(texts.length)
  for (const item of rawItems) {
    const index = item.index === undefined && texts.length === 1 ? 0 : item.index
    if (!Number.isInteger(index) || Number(index) < 0 || Number(index) >= texts.length || embeddings[Number(index)]) throw new InvalidEmbeddingVectorError()
    assertKnowledgeBaseEmbedding(item.embedding)
    embeddings[Number(index)] = item.embedding
  }
  if (embeddings.some(value => !value)) throw new InvalidEmbeddingVectorError()
  const usage = data.usage && typeof data.usage === 'object' ? data.usage as Record<string, unknown> : {}
  const rawTokens = Number(usage.total_tokens ?? usage.prompt_tokens)
  const rawUsageTokens = Number.isSafeInteger(rawTokens) && rawTokens >= 0 ? rawTokens : null
  const pricingRegion = readEmbeddingPricingDimension(usage.pricingRegion, usage.inference_geo, data.pricingRegion, data.inference_geo, config.trustedPricingRegion)
  const pricingTier = readEmbeddingPricingDimension(usage.pricingTier, usage.service_tier, data.pricingTier, data.service_tier, config.trustedPricingTier)
  const pricingRateType = readEmbeddingPricingDimension(usage.pricingRateType, usage.rate_type, data.pricingRateType, data.rate_type, config.trustedPricingRateType)
  const pricingScopeValid = pricingRegion !== undefined && pricingTier !== undefined && pricingRateType !== undefined
  const requestIds = [data.id, data.responseId, response.headers.get('x-request-id'), response.headers.get('request-id'), response.headers.get('x-goog-request-id')]
    .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value))
  return {
    embeddings,
    usageTokens: pricingScopeValid ? rawUsageTokens : null,
    providerRequestIds: [...new Set(requestIds)].slice(0, 5),
    pricingRegion: pricingRegion ?? null,
    pricingTier: pricingTier ?? null,
    pricingRateType: pricingRateType ?? null,
  }
}

export async function embedTextWithUsage(text: string, config: LLMConfig): Promise<{ embedding: number[]; usageTokens: number | null; providerRequestIds: string[]; pricingRegion: string | null; pricingTier: string | null; pricingRateType: string | null }> {
  const result = await embedTextsWithUsage([text], config, { maxTextChars: 50_000 })
  return { embedding: result.embeddings[0], usageTokens: result.usageTokens, providerRequestIds: result.providerRequestIds, pricingRegion: result.pricingRegion, pricingTier: result.pricingTier, pricingRateType: result.pricingRateType }
}

/** Backwards-compatible vector-only helper for ingestion and retrieval callers. */
export async function embedText(text: string, config: LLMConfig): Promise<number[]> {
  return (await embedTextWithUsage(text, config)).embedding
}

/**
 * SECURITY: `projectId` is trusted as given — this function does not
 * verify the caller's organization actually owns that project. Callers
 * MUST validate project ownership (e.g. via getOrgProjectIds(orgId))
 * before invoking this with a client-supplied projectId, or it becomes a
 * cross-tenant knowledge-base data leak. See api/v1/ai/rag/query/route.ts
 * for the correct call pattern.
 */
export async function vectorSearch(
  projectId: string,
  queryEmbedding: number[],
  topK = 5,
  minScore = 0.5,
  tags: string[] = [],
): Promise<Array<{ content: string; source: string; score: number }>> {
  if (queryEmbedding.length === 0) return []
  assertKnowledgeBaseEmbedding(queryEmbedding)
  topK = Math.max(1, Math.min(50, Math.floor(topK)))
  minScore = Math.max(0, Math.min(1, minScore))

  try {
    const requiredTags = [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(tag => /^[a-z0-9][a-z0-9-]{0,63}$/.test(tag)))].slice(0, 20)
    const { data, error } = await supabaseAdmin.rpc(requiredTags.length ? 'match_knowledge_base_by_tags' : 'match_knowledge_base', {
      p_project_id: projectId,
      p_query_embedding: queryEmbedding,
      p_match_count: topK,
      p_min_score: minScore,
      ...(requiredTags.length ? { p_required_tags: requiredTags } : {}),
    })

    if (error) {
      logger.error({ err: error }, 'Vector search error')
      throw new Error('Knowledge-base vector search failed')
    }

    return ((data || []) as Record<string, unknown>[]).map(item => ({
      content: item.content as string,
      source: item.source as string,
      score: Number(item.score || item.similarity || 0),
    }))
  } catch (err) {
    logger.error({ err }, 'Vector search exception')
    throw err instanceof Error ? err : new Error('Knowledge-base vector search failed')
  }
}

// ── Hybrid retrieval ─────────────────────────────────────
// Vector search finds passages with the same meaning but misses exact things (product codes, names, invoice
// numbers). Keyword search is the reverse. Hybrid retrieval runs both and merges the two ranked lists.

const KEYWORD_STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'can', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have',
  'how', 'i', 'if', 'in', 'is', 'it', 'its', 'me', 'my', 'of', 'on', 'or', 'our', 'so', 'that', 'the', 'their', 'there',
  'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
])
const MAX_KEYWORD_TERMS = 32

/** Single words worth searching for: lowercase, no common filler words, no duplicates, at most 32. */
export function keywordTermsFrom(query: string): string[] {
  const words = String(query ?? '').slice(0, 5_000).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? []
  const terms: string[] = []
  for (const word of words) {
    const trimmed = word.replace(/[-_]+$/g, '')
    const isCode = /\d/.test(trimmed) || trimmed.includes('-')
    if (!isCode && (trimmed.length < 3 || KEYWORD_STOPWORDS.has(trimmed))) continue
    if (!trimmed || terms.includes(trimmed)) continue
    terms.push(trimmed)
    if (terms.length >= MAX_KEYWORD_TERMS) break
  }
  return terms
}

export type HybridMatch = 'vector' | 'keyword' | 'both'
export interface HybridResult { content: string; source: string; score: number; matchedBy: HybridMatch }

const RRF_K = 60

/**
 * Reciprocal rank fusion: a passage's score is the sum of 1 / (60 + rank) over the lists it appears in, so one that
 * both searches like rises to the top without comparing their incompatible score scales. The score returned is that
 * sum divided by its largest possible value (appearing first in both lists), so it runs from 0 to 1.
 */
export function fuseRankedResults(
  vectorHits: Array<{ content: string; source: string }>,
  keywordHits: Array<{ content: string; source: string }>,
  limit: number,
): HybridResult[] {
  const merged = new Map<string, { content: string; source: string; rrf: number; vector: boolean; keyword: boolean }>()
  const add = (hits: Array<{ content: string; source: string }>, kind: 'vector' | 'keyword') => {
    hits.forEach((hit, index) => {
      const key = `${hit.source}\u0000${hit.content}`
      const entry = merged.get(key) ?? { content: hit.content, source: hit.source, rrf: 0, vector: false, keyword: false }
      entry.rrf += 1 / (RRF_K + index + 1)
      entry[kind] = true
      merged.set(key, entry)
    })
  }
  add(vectorHits, 'vector')
  add(keywordHits, 'keyword')
  const best = 2 / (RRF_K + 1)
  return [...merged.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, Math.max(1, limit))
    .map(entry => ({
      content: entry.content,
      source: entry.source,
      score: Number(Math.min(1, entry.rrf / best).toFixed(4)),
      matchedBy: entry.vector && entry.keyword ? 'both' : entry.vector ? 'vector' : 'keyword',
    }))
}

/** Keyword search over one project. Same trust rule as vectorSearch: the caller must have checked project ownership. */
export async function keywordSearch(
  projectId: string,
  query: string,
  topK = 10,
  tags: string[] = [],
): Promise<Array<{ content: string; source: string; score: number }>> {
  const terms = keywordTermsFrom(query)
  if (terms.length === 0) return []
  const requiredTags = [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(tag => /^[a-z0-9][a-z0-9-]{0,63}$/.test(tag)))].slice(0, 20)
  const { data, error } = await supabaseAdmin.rpc('keyword_search_knowledge_base', {
    p_project_id: projectId,
    p_terms: terms,
    p_match_count: Math.max(1, Math.min(50, Math.floor(topK))),
    p_required_tags: requiredTags,
  })
  if (error) throw new Error('Knowledge-base keyword search failed')
  return ((data || []) as Record<string, unknown>[]).map(item => ({
    content: String(item.content ?? ''),
    source: String(item.source ?? ''),
    score: Number(item.score || 0),
  }))
}

/**
 * Vector and keyword search together. The vector leg keeps its similarity floor (`minScore`), the keyword leg does not,
 * so an exact code is found even when the question's wording is unlike the passage. If the keyword leg fails (for
 * example the database update has not been applied yet) the answer falls back to vector results and the failure is
 * logged, never hidden. If the vector leg fails the search fails, as before.
 */
export async function hybridSearch(
  projectId: string,
  queryText: string,
  queryEmbedding: number[],
  topK = 5,
  minScore = 0.5,
  tags: string[] = [],
): Promise<HybridResult[]> {
  const wanted = Math.max(1, Math.min(50, Math.floor(topK)))
  const [vectorHits, keywordHits] = await Promise.all([
    vectorSearch(projectId, queryEmbedding, wanted * 2, minScore, tags),
    keywordSearch(projectId, queryText, wanted * 2, tags).catch((err) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'Keyword search failed; using vector results only')
      return [] as Array<{ content: string; source: string; score: number }>
    }),
  ])
  return fuseRankedResults(vectorHits, keywordHits, wanted)
}
