import crypto from 'node:crypto'
import { buildServerAiConfig } from '@/services/ai-orchestrator'
import { gateEmbeddingModel } from '@/services/ai-model-gate'
import { reserveAiRunBudget, finalizeAiRunBudget } from '@/services/ai-budget'
import { ingestKnowledgeBaseDocument, DuplicateDocumentError } from '@/services/knowledge-base-ingestion'
import logger from '@/lib/logger'
import { resolveProjectOpenAiCredential } from '@/services/project-openai-credential'

/**
 * Store one document in the knowledge base under the organization's AI rules: model policy first, then the daily
 * token budget is reserved, then the text is embedded and saved, then the real usage is charged. Used by the upload
 * route and by the background reader, so both obey the same rules and neither can spend what the other would refuse.
 *
 * It never throws for an expected refusal. `message` is always safe to show to the person.
 */
export type IngestRefusalKind = 'model_policy' | 'budget' | 'not_configured' | 'duplicate' | 'bad_request' | 'failed'

export type IngestOutcome =
  | { ok: true; ingestion: Awaited<ReturnType<typeof ingestKnowledgeBaseDocument>> }
  | { ok: false; kind: IngestRefusalKind; message: string; status: number; code?: string }

export async function ingestWithBudget(params: {
  orgId: string
  projectId: string
  source: string
  sourcePath: string
  content: string
  tags?: string[]
  version?: number
  replacesDocumentId?: string
  credentialId?: string
}): Promise<IngestOutcome> {
  const { orgId, projectId, source, sourcePath, content, tags, version, replacesDocumentId, credentialId } = params
  const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'
  let aiConfig: ReturnType<typeof buildServerAiConfig>
  let apiKey = ''
  try {
    const credential = await resolveProjectOpenAiCredential({ orgId, projectId, credentialId })
    if (!credential.ok) {
      if (credential.reason === 'ambiguous') return { ok: false, kind: 'bad_request', message: 'Select which OpenAI credential this project should use for embeddings.', status: 400 }
      if (credential.reason === 'invalid_credential') return { ok: false, kind: 'bad_request', message: 'The selected OpenAI credential is invalid or does not belong to this project.', status: 400 }
      if (credential.reason === 'project_not_found') return { ok: false, kind: 'bad_request', message: 'Project not found in your organization.', status: 404 }
      return { ok: false, kind: 'not_configured', message: 'Connect a valid OpenAI API-key credential to this project, configure a local AI endpoint, or explicitly enable platform credentials for a single-tenant deployment.', status: 503 }
    }
    apiKey = credential.apiKey
    aiConfig = buildServerAiConfig(apiKey, embeddingModel, { embeddingModel })
  } catch (error) {
    logger.error({ err: error, projectId }, 'Could not resolve project OpenAI credential for knowledge-base ingestion')
    return { ok: false, kind: 'not_configured', message: 'Could not resolve the project OpenAI credential. Try again later.', status: 503 }
  }
  const budgetRunId = `knowledge-base-ingest:${crypto.randomUUID()}`
  // Reserve against the document size before any embedding request. The estimate includes a conservative
  // allowance for overlapping chunks.
  const requestedBudgetTokens = Math.min(327680, Math.max(1000, Math.ceil(content.length * 1.5) + 2048))
  let budgetReserved = false
  let budgetFinalized = false

  // Org model policy for the embedding model, fail closed, before any budget is reserved.
  const gate = await gateEmbeddingModel({
    orgId, provider: aiConfig.provider, model: embeddingModel,
    estimatedTokens: Math.min(8_192, Math.ceil(Math.min(content.length, 4_000) * 1.5)), task: 'knowledge_base',
  })
  if (!gate.ok) return { ok: false, kind: 'model_policy', message: gate.message, status: gate.status, code: gate.code }

  try {
    const reservation = await reserveAiRunBudget(orgId, budgetRunId, requestedBudgetTokens, {
      operation: 'knowledge_base_ingestion', provider: aiConfig.provider, model: aiConfig.model,
    })
    if (!reservation.allowed) {
      const message = reservation.message ?? `Daily AI token budget reached (${reservation.used_tokens.toLocaleString()} of ${reservation.daily_limit.toLocaleString()} tokens reserved or used). Ask an organization admin to adjust the limit.`
      return { ok: false, kind: 'budget', message, status: 403 }
    }
    budgetReserved = true
    const ingestion = await ingestKnowledgeBaseDocument({ projectId, source, sourcePath, content, tags, version, replacesDocumentId, apiKey, embeddingModel })
    const chargedTokens = ingestion.usageReported && ingestion.usageTokens !== null ? ingestion.usageTokens : requestedBudgetTokens
    await finalizeAiRunBudget(orgId, budgetRunId, chargedTokens, 'completed', {
      inputTokens: ingestion.usageTokens,
      outputTokens: 0,
      usageReported: ingestion.usageReported,
      providerRequestIds: ingestion.providerRequestIds,
      pricingRegion: ingestion.pricingRegion,
      pricingTier: ingestion.pricingTier,
      pricingRateType: ingestion.pricingRateType,
    })
    budgetFinalized = true
    return { ok: true, ingestion }
  } catch (err) {
    if (budgetReserved && !budgetFinalized) {
      try { await finalizeAiRunBudget(orgId, budgetRunId, requestedBudgetTokens, 'failed') }
      catch (finalizeError) { logger.error({ finalizeError, budgetRunId }, 'Failed to preserve knowledge-base ingestion budget reservation') }
    }
    logger.error({ err, projectId, source }, 'Knowledge base ingestion failed')
    if (err instanceof Error && err.message.includes('OPENAI_API_KEY')) {
      return { ok: false, kind: 'not_configured', message: 'Knowledge-base ingestion is not configured', status: 503 }
    }
    if (err instanceof DuplicateDocumentError) {
      return { ok: false, kind: 'duplicate', message: 'This content is already in the knowledge base.', status: 409, code: 'DUPLICATE_DOCUMENT' }
    }
    const message = err instanceof Error ? err.message : ''
    if (message.startsWith('Document exceeds ') || message === 'Document content is empty') {
      return { ok: false, kind: 'bad_request', message, status: 400 }
    }
    return { ok: false, kind: 'failed', message: 'Knowledge base ingestion failed. Try again, and contact support if it keeps failing.', status: 500 }
  }
}
