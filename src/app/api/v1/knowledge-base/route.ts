import { NextResponse } from 'next/server'
import { createHandlers, serverError, ok, created, badRequest, forbidden, notFound, parseValidatedPagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateKnowledgeBaseSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import { ExtractionError, readUploadedDocument } from '@/services/document-text-extraction'
import { ingestKnowledgeBaseDocument, contentHashOf, findDuplicateDocument, findDocumentVersion, removeDocument, DuplicateDocumentError } from '@/services/knowledge-base-ingestion'
import { buildServerAiConfig } from '@/services/ai-orchestrator'
import { serviceUnavailable } from '@/lib/api-handler'
import crypto from 'node:crypto'
import { gateEmbeddingModel } from '@/services/ai-model-gate'
import { reserveAiRunBudget, finalizeAiRunBudget } from '@/services/ai-budget'
import { readBoundedRequestJson } from '@/services/http-utils'
import { startIngestionRecord, finishIngestionRecord } from '@/services/knowledge-ingestion-log'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'source', 'source_path', 'chunk_index', 'status'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) {
      log.info('No projects found in org, returning empty list')
      return ok(paginatedResponse([], page, pageSize, 0))
    }

    const projectId = url.searchParams.get('projectId')

    let query = supabaseAdmin
      .from(TABLES.knowledge_base)
      .select('id, document_id, project_id, source, source_path, chunk_index, chunk_count, metadata, status, created_at', { count: 'exact' })
      .in('project_id', projectIds)
      .eq('chunk_index', 0)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (projectId) query = query.eq('project_id', projectId)
    if (pagination.search) query = query.ilike('source_path', `%${pagination.search}%`)
    if (pagination.status) query = query.eq('status', pagination.status)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch knowledge base items')
      return serverError('Failed to fetch knowledge base items')
    }

    log.info({ page, pageSize, total: count }, 'Fetched knowledge base items')
    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
  },

  async POST(req, ctx, _params) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Insufficient organization permissions')
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      // The schema caps document text at 200k characters, but req.json()
      // buffers an unbounded body before schema validation. Enforce a streaming
      // byte limit first so oversized uploads cannot exhaust API memory.
      body = await readBoundedRequestJson(req, 3_000_000)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const result = validateInput(CreateKnowledgeBaseSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Knowledge base creation validation failed')
      return badRequest(result.error)
    }

    const { projectId, source, sourcePath, tags, replaceDocumentId } = result.data
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    let content = result.data.content ?? ''
    if (result.data.fileBase64 !== undefined) {
      // PDF, Word and Excel files are read on the server, where the limits on size and structure are enforced.
      try {
        content = await readUploadedDocument(sourcePath, result.data.fileBase64)
      } catch (err) {
        if (err instanceof ExtractionError) return badRequest(err.message)
        log.error({ error: err instanceof Error ? err.message : String(err) }, 'Unexpected document extraction failure')
        return badRequest('This file could not be read')
      }
      if (content.length > 200_000) return badRequest('The text in this file is over the 200,000 character limit. Split it into smaller files')
    }

    // Duplicates and replacements are settled before any embedding money is reserved or spent.
    let version = 1
    if (replaceDocumentId) {
      const current = await findDocumentVersion(projectId, replaceDocumentId)
      if (!current) return notFound('The document to replace was not found in this project')
      version = current.version + 1
    }
    const duplicate = await findDuplicateDocument(projectId, contentHashOf(content))
    if (duplicate) {
      const unchanged = duplicate.documentId === replaceDocumentId
      return NextResponse.json({
        success: false, code: 'DUPLICATE_DOCUMENT', documentId: duplicate.documentId,
        error: unchanged ? 'This document is already up to date. Nothing changed.' : `This content is already in the knowledge base as ${duplicate.sourcePath}.`,
      }, { status: 409 })
    }

    // From here the attempt is on the record, so a refusal or failure is visible in the upload history.
    const recordId = await startIngestionRecord({ orgId: ctx.orgId, projectId, sourcePath, userId: ctx.userId })
    const refuse = async (message: string, response: NextResponse) => {
      await finishIngestionRecord(recordId, { ok: false, message })
      return response
    }

    const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'
    const aiConfig = buildServerAiConfig(process.env.OPENAI_API_KEY || '', embeddingModel, { embeddingModel })
    const budgetRunId = `knowledge-base-ingest:${crypto.randomUUID()}`
    // Reserve against the maximum document size before any embedding request.
    // The estimate includes a conservative allowance for overlapping chunks.
    const requestedBudgetTokens = Math.min(327680, Math.max(1000, Math.ceil(content.length * 1.5) + 2048))
    let budgetReserved = false
    let budgetFinalized = false
    // Org model policy for the embedding model, fail closed, before any budget is reserved.
    const embeddingGate = await gateEmbeddingModel({ orgId: ctx.orgId, provider: aiConfig.provider, model: embeddingModel, estimatedTokens: Math.min(8_192, Math.ceil(Math.min(content.length, 4_000) * 1.5)), task: 'knowledge_base' })
    if (!embeddingGate.ok) return refuse(embeddingGate.message, NextResponse.json({ success: false, error: embeddingGate.message, code: embeddingGate.code }, { status: embeddingGate.status }))
    try {
      const reservation = await reserveAiRunBudget(ctx.orgId, budgetRunId, requestedBudgetTokens, {
        operation: 'knowledge_base_ingestion', provider: aiConfig.provider, model: aiConfig.model,
      })
      if (!reservation.allowed) {
        const message = reservation.message ?? `Daily AI token budget reached (${reservation.used_tokens.toLocaleString()} of ${reservation.daily_limit.toLocaleString()} tokens reserved or used). Ask an organization admin to adjust the limit.`
        return refuse(message, forbidden(message))
      }
      budgetReserved = true
      const ingestion = await ingestKnowledgeBaseDocument({ projectId, source, sourcePath, content, tags, version, replacesDocumentId: replaceDocumentId })
      const chargedTokens = ingestion.usageReported && ingestion.usageTokens !== null ? ingestion.usageTokens : requestedBudgetTokens
      await finalizeAiRunBudget(ctx.orgId, budgetRunId, chargedTokens, 'completed', {
        inputTokens: ingestion.usageTokens,
        outputTokens: 0,
        usageReported: ingestion.usageReported,
        providerRequestIds: ingestion.providerRequestIds,
        pricingRegion: ingestion.pricingRegion,
        pricingTier: ingestion.pricingTier,
        pricingRateType: ingestion.pricingRateType,
      })
      budgetFinalized = true
      // The old version goes only after the new one is safely stored, so a failure never leaves a gap.
      if (replaceDocumentId && !(await removeDocument(projectId, replaceDocumentId))) {
        log.error({ projectId, replaceDocumentId }, 'Replaced knowledge base document could not be removed; delete it manually')
      }
      log.info({ projectId, source, chunks: ingestion.rows.length, usageReported: ingestion.usageReported }, 'Knowledge base document ingested')
      await finishIngestionRecord(recordId, { ok: true, documentId: String(ingestion.rows[0]?.document_id ?? ''), chunks: ingestion.rows.length })
      return created(ingestion.rows)
    } catch (err) {
      if (budgetReserved && !budgetFinalized) {
        try { await finalizeAiRunBudget(ctx.orgId, budgetRunId, requestedBudgetTokens, 'failed') }
        catch (finalizeError) { log.error({ finalizeError, budgetRunId }, 'Failed to preserve knowledge-base ingestion budget reservation') }
      }
      log.error({ err, projectId, source }, 'Knowledge base ingestion failed')
      if (err instanceof Error && err.message.includes('OPENAI_API_KEY')) {
        return refuse('Knowledge-base ingestion is not configured', serviceUnavailable('Knowledge-base ingestion is not configured'))
      }
      if (err instanceof DuplicateDocumentError) {
        const message = 'This content is already in the knowledge base.'
        return refuse(message, NextResponse.json({ success: false, code: 'DUPLICATE_DOCUMENT', error: message }, { status: 409 }))
      }
      const message = err instanceof Error ? err.message : ''
      if (message.startsWith('Document exceeds ') || message === 'Document content is empty') {
        return refuse(message, badRequest(message))
      }
      return refuse('Knowledge base ingestion failed. Try again, and contact support if it keeps failing.', serverError('Knowledge base ingestion failed'))
    }
  },
})

export const { GET, POST } = handlers
