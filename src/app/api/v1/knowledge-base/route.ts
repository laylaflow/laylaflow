import { NextResponse } from 'next/server'
import { createHandlers, serverError, ok, created, badRequest, forbidden, notFound, parseValidatedPagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateKnowledgeBaseSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import { ExtractionError, readUploadedDocument } from '@/services/document-text-extraction'
import { contentHashOf, findDuplicateDocument, findDocumentVersion, removeDocument } from '@/services/knowledge-base-ingestion'
import { ingestWithBudget } from '@/services/knowledge-ingest-with-budget'
import { serviceUnavailable } from '@/lib/api-handler'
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

    const { projectId, source, sourcePath, tags, replaceDocumentId, credentialId } = result.data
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

    const outcome = await ingestWithBudget({ orgId: ctx.orgId, projectId, source, sourcePath, content, tags, version, replacesDocumentId: replaceDocumentId, credentialId })
    if (!outcome.ok) {
      switch (outcome.kind) {
        case 'model_policy': return refuse(outcome.message, NextResponse.json({ success: false, error: outcome.message, code: outcome.code }, { status: outcome.status }))
        case 'budget': return refuse(outcome.message, forbidden(outcome.message))
        case 'not_configured': return refuse(outcome.message, serviceUnavailable(outcome.message))
        case 'duplicate': return refuse(outcome.message, NextResponse.json({ success: false, code: 'DUPLICATE_DOCUMENT', error: outcome.message }, { status: 409 }))
        case 'bad_request': return refuse(outcome.message, badRequest(outcome.message))
        default: return refuse(outcome.message, serverError('Knowledge base ingestion failed'))
      }
    }
    const { ingestion } = outcome
    // The old version goes only after the new one is safely stored, so a failure never leaves a gap.
    if (replaceDocumentId && !(await removeDocument(projectId, replaceDocumentId))) {
      log.error({ projectId, replaceDocumentId }, 'Replaced knowledge base document could not be removed; delete it manually')
    }
    log.info({ projectId, source, chunks: ingestion.rows.length, usageReported: ingestion.usageReported }, 'Knowledge base document ingested')
    await finishIngestionRecord(recordId, { ok: true, documentId: String(ingestion.rows[0]?.document_id ?? ''), chunks: ingestion.rows.length })
    return created(ingestion.rows)
  },
})

export const { GET, POST } = handlers
