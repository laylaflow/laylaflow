import { embedTextsWithUsage } from './rag-service'
import { buildServerAiConfig } from './ai-orchestrator'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import crypto from 'node:crypto'
import { contentHashOf, DuplicateDocumentError } from './knowledge-base-rules'

export { contentHashOf, DuplicateDocumentError }

const MAX_DOCUMENT_CHARS = 200_000
const CHUNK_SIZE = 4_000
const CHUNK_OVERLAP = 400
/** Chunks sent to the embedding provider in one request. A full 200,000 character document is about 55 chunks. */
export const EMBEDDING_BATCH_SIZE = 50

/** The document in this project that already holds exactly this content, if any. */
export async function findDuplicateDocument(projectId: string, hash: string): Promise<{ documentId: string; sourcePath: string } | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.knowledge_base)
    .select('document_id, source_path')
    .eq('project_id', projectId)
    .eq('chunk_index', 0)
    .eq('metadata->>contentHash', hash)
    .limit(1)
  if (error) throw new Error('Could not check for a duplicate document')
  const row = data?.[0]
  return row ? { documentId: String(row.document_id), sourcePath: String(row.source_path) } : null
}

/** The current version of a document in this project (documents from before versioning count as version 1). */
export async function findDocumentVersion(projectId: string, documentId: string): Promise<{ version: number; sourcePath: string } | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.knowledge_base)
    .select('source_path, metadata')
    .eq('project_id', projectId)
    .eq('document_id', documentId)
    .eq('chunk_index', 0)
    .limit(1)
  if (error) throw new Error('Could not read the document to replace')
  const row = data?.[0]
  if (!row) return null
  const version = Number((row.metadata as Record<string, unknown> | null)?.version)
  return { version: Number.isInteger(version) && version >= 1 ? version : 1, sourcePath: String(row.source_path) }
}

/** Remove a replaced document, only inside the project it was found in. */
export async function removeDocument(projectId: string, documentId: string): Promise<boolean> {
  const { error } = await supabaseAdmin.from(TABLES.knowledge_base).delete().eq('project_id', projectId).eq('document_id', documentId)
  return !error
}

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
  /** Version number for this text (1 for a new document, previous version plus one for a replacement). */
  version?: number
  /** The document this one replaces, recorded for traceability. */
  replacesDocumentId?: string
  apiKey: string
  embeddingModel: string
}): Promise<{ rows: Record<string, unknown>[]; usageTokens: number | null; usageReported: boolean; model: string; providerRequestIds: string[]; pricingRegion: string | null; pricingTier: string | null; pricingRateType: string | null }> {
  if (params.content.length > MAX_DOCUMENT_CHARS) {
    throw new Error(`Document exceeds the ${MAX_DOCUMENT_CHARS.toLocaleString()} character limit`)
  }

  const chunks = chunkDocument(params.content)
  if (chunks.length === 0) throw new Error('Document content is empty')

  if (typeof params.apiKey !== 'string' || params.apiKey.length > 5000) {
    throw new Error('Knowledge-base embedding credential is invalid')
  }

  const apiKey = params.apiKey
  const model = params.embeddingModel
  const embeddings: number[][] = []
  let usageTokens = 0
  let usageReported = true
  const providerRequestIds: string[] = []
  let pricingRegion: string | null = null, pricingTier: string | null = null, pricingRateType: string | null = null
  let pricingScopeInitialized = false, pricingScopeConsistent = true
  for (let from = 0; from < chunks.length; from += EMBEDDING_BATCH_SIZE) {
    const batch = chunks.slice(from, from + EMBEDDING_BATCH_SIZE)
    // One provider request per batch. The batch call checks that every vector came back once, in order,
    // and with the right size, so a short or reordered reply fails the whole document instead of misfiling text.
    const embeddingResult = await embedTextsWithUsage(batch, buildServerAiConfig(apiKey, model, { embeddingModel: model }), { maxTextChars: 50_000 })
    if (embeddingResult.usageTokens === null) usageReported = false
    else usageTokens += embeddingResult.usageTokens
    providerRequestIds.push(...embeddingResult.providerRequestIds)
    if (!pricingScopeInitialized) {
      pricingRegion = embeddingResult.pricingRegion; pricingTier = embeddingResult.pricingTier; pricingRateType = embeddingResult.pricingRateType
      pricingScopeInitialized = true
    } else if (pricingRegion !== embeddingResult.pricingRegion || pricingTier !== embeddingResult.pricingTier || pricingRateType !== embeddingResult.pricingRateType) pricingScopeConsistent = false
    for (const embedding of embeddingResult.embeddings) {
      if (embedding.length !== 1536) {
        throw new Error('Embedding provider returned an invalid vector dimension')
      }
      embeddings.push(embedding)
    }
  }
  if (embeddings.length !== chunks.length) throw new Error('Embedding provider returned an invalid vector dimension')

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
      contentHash: contentHashOf(params.content),
      version: params.version ?? 1,
      ...(params.replacesDocumentId ? { replacesDocumentId: params.replacesDocumentId } : {}),
    },
    embedding: embeddings[index],
    status: 'ready',
  }))

  const { data, error } = await supabaseAdmin
    .from(TABLES.knowledge_base)
    .insert(rows)
    .select('id, document_id, project_id, source, source_path, chunk_index, chunk_count, content, metadata, status, created_at')

  if (error?.code === '23505') throw new DuplicateDocumentError()
  if (error || !data) {
    logger.error({ error, projectId: params.projectId, source: params.source }, 'Knowledge-base persistence failed')
    throw new Error('Failed to persist knowledge-base document')
  }

  return { rows: data as Record<string, unknown>[], usageTokens: usageReported ? usageTokens : null, usageReported, model, providerRequestIds: [...new Set(providerRequestIds)].slice(0, 100), pricingRegion, pricingTier, pricingRateType }
}
