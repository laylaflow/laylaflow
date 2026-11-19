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

export async function embedTextWithUsage(text: string, config: LLMConfig): Promise<{ embedding: number[]; usageTokens: number | null; providerRequestIds: string[]; pricingRegion: string | null; pricingTier: string | null; pricingRateType: string | null }> {
  const provider = config.provider

  if (provider === 'openai' || provider === 'local') {
    // Public OpenAI destinations remain fixed. A custom URL is accepted only
    // for the explicitly configured local provider and is still URL-pinned.
    const url = provider === 'local'
      ? `${assertLoopbackHttpUrl(String(config.baseUrl || '')).toString().replace(/\/+$/, '')}/embeddings`
      : 'https://api.openai.com/v1/embeddings'
    assertSafeOutboundUrl(url, { allowPrivate: provider === 'local', allowHttp: provider === 'local' })
    // safeFetch resolves the provider host once, validates every DNS answer and connects to
    // that exact IP (DNS-rebinding closed). The standalone assert above is kept as defense in depth.
    const response = await safeFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ input: text, model: config.embeddingModel || 'text-embedding-3-small' }),
      signal: AbortSignal.timeout(30000),
      redirect: 'manual',
    }, { allowPrivate: provider === 'local', allowHttp: provider === 'local' })
    if (response.status >= 300 && response.status < 400) throw new Error('Embedding provider redirects are not followed for authenticated requests')
    if (!response.ok) throw new Error(`Embedding provider returned HTTP ${response.status}`)
    const data = await readBoundedJson(response)
    const item = ((data.data as unknown[]) || [])[0] as Record<string, unknown> | undefined
    const usage = data.usage && typeof data.usage === 'object' ? data.usage as Record<string, unknown> : {}
    const rawTokens = Number(usage.total_tokens ?? usage.prompt_tokens)
    const rawUsageTokens = Number.isSafeInteger(rawTokens) && rawTokens >= 0 ? rawTokens : null
    const pricingRegion = readEmbeddingPricingDimension(usage.pricingRegion, usage.inference_geo, data.pricingRegion, data.inference_geo, config.trustedPricingRegion)
    const pricingTier = readEmbeddingPricingDimension(usage.pricingTier, usage.service_tier, data.pricingTier, data.service_tier, config.trustedPricingTier)
    const pricingRateType = readEmbeddingPricingDimension(usage.pricingRateType, usage.rate_type, data.pricingRateType, data.rate_type, config.trustedPricingRateType)
    const pricingScopeValid = pricingRegion !== undefined && pricingTier !== undefined && pricingRateType !== undefined
    const usageTokens = pricingScopeValid ? rawUsageTokens : null
    const requestIds = [data.id, data.responseId, response.headers.get('x-request-id'), response.headers.get('request-id'), response.headers.get('x-goog-request-id')].filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value))
    const embedding = item?.embedding
    assertKnowledgeBaseEmbedding(embedding)
    return { embedding, usageTokens, providerRequestIds: [...new Set(requestIds)].slice(0, 5), pricingRegion:pricingRegion ?? null, pricingTier:pricingTier ?? null, pricingRateType:pricingRateType ?? null }
  }

  throw new Error(`Embeddings are not supported for provider: ${provider}`)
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
): Promise<Array<{ content: string; source: string; score: number }>> {
  if (queryEmbedding.length === 0) return []
  assertKnowledgeBaseEmbedding(queryEmbedding)
  topK = Math.max(1, Math.min(50, Math.floor(topK)))
  minScore = Math.max(0, Math.min(1, minScore))

  try {
    const { data, error } = await supabaseAdmin.rpc('match_knowledge_base', {
      p_project_id: projectId,
      p_query_embedding: queryEmbedding,
      p_match_count: topK,
      p_min_score: minScore,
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
