import { embedTextWithUsage } from './rag-service'
import { buildServerAiConfig } from './ai-orchestrator'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import crypto from 'node:crypto'

const MAX_DOCUMENT_CHARS = 200_000
const CHUNK_SIZE = 4_000
const CHUNK_OVERLAP = 400

function chunkDocument(content: string): string[] {
  const normalized = content.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  const chunks: string[] = []
  let start = 0
  while (start < normalized.length) {
    const end = Math.min(normalized.length, start + CHUNK_SIZE)
    const chunk = normalized.slice(start, end).trim()
    if (chunk) chunks.push(chunk)
    if (end >= normalized.length) break
    start = Math.max(0, end - CHUNK_OVERLAP)
  }
  return chunks
}

export async function ingestKnowledgeBaseDocument(params: {
  projectId: string
  source: string
  sourcePath: string
  content: string
  tags?: string[]
}): Promise<{ rows: Record<string, unknown>[]; usageTokens: number | null; usageReported: boolean; model: string; providerRequestIds: string[]; pricingRegion: string | null; pricingTier: string | null; pricingRateType: string | null }> {
  if (params.content.length > MAX_DOCUMENT_CHARS) {
    throw new Error(`Document exceeds the ${MAX_DOCUMENT_CHARS.toLocaleString()} character limit`)
  }

  const chunks = chunkDocument(params.content)
  if (chunks.length === 0) throw new Error('Document content is empty')

  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) {
    throw new Error('Knowledge-base embeddings require OPENAI_API_KEY to be configured')
  }

  const model = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'
  const embeddings: number[][] = []
  let usageTokens = 0
  let usageReported = true
  const providerRequestIds: string[] = []
  let pricingRegion: string | null = null, pricingTier: string | null = null, pricingRateType: string | null = null
  let pricingScopeInitialized = false, pricingScopeConsistent = true
  for (const chunk of chunks) {
    const embeddingResult = await embedTextWithUsage(chunk, buildServerAiConfig(apiKey, model, { embeddingModel: model }))
    const embedding = embeddingResult.embedding
    if (embeddingResult.usageTokens === null) usageReported = false
    else usageTokens += embeddingResult.usageTokens
    providerRequestIds.push(...embeddingResult.providerRequestIds)
    if (!pricingScopeInitialized) {
      pricingRegion = embeddingResult.pricingRegion; pricingTier = embeddingResult.pricingTier; pricingRateType = embeddingResult.pricingRateType
      pricingScopeInitialized = true
    } else if (pricingRegion !== embeddingResult.pricingRegion || pricingTier !== embeddingResult.pricingTier || pricingRateType !== embeddingResult.pricingRateType) pricingScopeConsistent = false
    if (embedding.length !== 1536) {
      throw new Error('Embedding provider returned an invalid vector dimension')
    }
    embeddings.push(embedding)
  }

  usageReported = usageReported && pricingScopeConsistent
  const documentId = `doc-${crypto.randomUUID()}`
  const rows = chunks.map((chunk, index) => ({
    id: `kb-${crypto.randomUUID()}`,
    document_id: documentId,
    project_id: params.projectId,
    source: params.source,
    source_path: params.sourcePath,
    chunk_index: index,
    chunk_count: chunks.length,
    content: chunk,
    metadata: {
      ingestedBy: process.env.LAYLAFLOW_LOCAL_AI_BASE_URL ? 'local' : 'openai',
      embeddingModel: model,
      tags: [...new Set((params.tags || []).map(tag => tag.trim().toLowerCase()).filter(Boolean))],
    },
    embedding: embeddings[index],
    status: 'ready',
  }))

  const { data, error } = await supabaseAdmin
    .from(TABLES.knowledge_base)
    .insert(rows)
    .select('id, document_id, project_id, source, source_path, chunk_index, chunk_count, content, metadata, status, created_at')

  if (error || !data) {
    logger.error({ error, projectId: params.projectId, source: params.source }, 'Knowledge-base persistence failed')
    throw new Error('Failed to persist knowledge-base document')
  }

  return { rows: data as Record<string, unknown>[], usageTokens: usageReported ? usageTokens : null, usageReported, model, providerRequestIds: [...new Set(providerRequestIds)].slice(0, 100), pricingRegion, pricingTier, pricingRateType }
}
