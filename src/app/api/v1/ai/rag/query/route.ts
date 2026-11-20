import { gateAiModel, gateEmbeddingModel } from '@/services/ai-model-gate'
import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, forbidden, serverError, getOrgProjectIds, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { buildServerAiConfig, runRAGPipeline } from '@/services/ai-orchestrator'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import crypto from 'node:crypto'
import { reserveAiRunBudget, finalizeAiRunBudget } from '@/services/ai-budget'

const handlers = createHandlers({
  async POST(req, ctx, _params) {
    try {
      const ragRate = await checkRateLimit(`rag:${ctx.userId}`, 20, 60_000)
      if (!ragRate.allowed) return rateLimited(Math.max(1, Math.ceil((ragRate.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('RAG service temporarily unavailable')
    }

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 128 * 1024)
    } catch {
      return badRequest('Invalid JSON body')
    }

    const { projectId, query, credentialId, model, topK, minScore, systemPrompt } = body
    if (!projectId || !query) return badRequest('projectId and query are required')
    if (typeof query !== 'string' || query.length > 50_000) return badRequest('query is too large')
    if (typeof systemPrompt === 'string' && systemPrompt.length > 20_000) return badRequest('systemPrompt is too large')

    // AUDIT-005 fix: projectId comes straight from the client body. Without
    // verifying it belongs to the caller's own org, any authenticated user
    // could query another organization's private knowledge base by
    // supplying that organization's projectId (cross-tenant data leak).
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(String(projectId))) {
      return forbidden('Project not found in your organization')
    }

    let apiKey = process.env.OPENAI_API_KEY || ''
    if (credentialId !== undefined) {
      if (typeof credentialId !== 'string' || credentialId.length > 200) return badRequest('Invalid credentialId')
      const { data: credential, error: credentialError } = await supabaseAdmin
        .from(TABLES.credentials)
        .select('id, project_id, integration_id, auth_type, encrypted_data')
        .eq('id', credentialId)
        .eq('project_id', String(projectId))
        .maybeSingle()
      if (credentialError) return serverError('Failed to load AI credential')
      if (!credential || credential.integration_id !== 'openai' || credential.auth_type !== 'api_key') {
        return badRequest('Select an OpenAI API-key credential belonging to this project')
      }
      try {
        const decrypted = await decryptCredentialAsync(String(credential.encrypted_data || ''))
        apiKey = String(decrypted.api_key || decrypted.apiKey || '')
      } catch {
        return serverError('Failed to decrypt AI credential')
      }
      if (!apiKey) return badRequest('The selected OpenAI credential does not contain an API key')
    }
    if (!apiKey) return serviceUnavailable('Configure OPENAI_API_KEY or select a project-scoped OpenAI credential')
    const topKValue = topK === undefined ? 5 : Number(topK)
    const minScoreValue = minScore === undefined ? 0.5 : Number(minScore)
    if (!Number.isInteger(topKValue) || topKValue < 1 || topKValue > 50) return badRequest('topK must be an integer between 1 and 50')
    if (!Number.isFinite(minScoreValue) || minScoreValue < 0 || minScoreValue > 1) return badRequest('minScore must be between 0 and 1')

    const config = buildServerAiConfig(apiKey, String(model || 'gpt-4o-mini'), { maxTokens: 2048, embeddingModel: 'text-embedding-3-small' })
    const providerValue = config.provider

    let budgetRunId = ''
    let finalized = false
    let reservedBudgetTokens = 0
    try {
      budgetRunId = `rag:${crypto.randomUUID()}`
      // RAG includes up to 32,000 characters of retrieved context in addition to the request prompt.
      const estimatedInputTokens = Math.ceil((String(query).length + (typeof systemPrompt === 'string' ? systemPrompt.length : 0) + 32_000) / 3)
      reservedBudgetTokens = Math.min(327680, Math.max(14_000, estimatedInputTokens + 2048))
      // Org model policy (allowlist / cost ceiling), fail closed, before any budget is reserved.
      const modelGate = await gateAiModel({ orgId: ctx.orgId, provider: config.provider, model: config.model, estimatedInputTokens, maxOutputTokens: 2048, task: 'rag' })
      if (!modelGate.ok) return NextResponse.json({ success: false, error: modelGate.message, code: modelGate.code }, { status: modelGate.status })
      const embeddingGate = await gateEmbeddingModel({ orgId: ctx.orgId, provider: config.provider, model: config.embeddingModel || 'text-embedding-3-small', estimatedTokens: Math.ceil(String(query).length * 1.5), task: 'knowledge_base' })
      if (!embeddingGate.ok) return NextResponse.json({ success: false, error: embeddingGate.message, code: embeddingGate.code }, { status: embeddingGate.status })
      const reservation = await reserveAiRunBudget(ctx.orgId, budgetRunId, reservedBudgetTokens, { operation: 'rag_query', provider: providerValue, model: config.model })
      if (!reservation.allowed) return forbidden(reservation.message ?? `Daily AI token budget reached (${reservation.used_tokens.toLocaleString()} of ${reservation.daily_limit.toLocaleString()} tokens reserved or used). Ask an organization admin to adjust the limit.`)
      const result = await runRAGPipeline({
        projectId: String(projectId),
        query: String(query),
        config: { ...config, maxTokens: 2048 },
        topK: topKValue,
        minScore: minScoreValue,
        systemPrompt: systemPrompt ? String(systemPrompt) : undefined,
      })
      // Embedding usage is not returned by the provider response contract, so account for the query embedding with a conservative character-based estimate.
      const chargedTokens = result.totalTokens.usageReported && result.totalTokens.embeddingTokens !== null
        ? result.totalTokens.totalTokens + result.totalTokens.embeddingTokens
        : reservedBudgetTokens
      await finalizeAiRunBudget(ctx.orgId, budgetRunId, chargedTokens, 'completed', { inputTokens: result.totalTokens.promptTokens, outputTokens: result.totalTokens.completionTokens, embeddingTokens: result.totalTokens.embeddingTokens, embeddingModel: result.totalTokens.embeddingModel, cacheReadInputTokens: result.totalTokens.cacheReadInputTokens, cacheWrite5mInputTokens: result.totalTokens.cacheWrite5mInputTokens, cacheWrite1hInputTokens: result.totalTokens.cacheWrite1hInputTokens, cacheWrite30mInputTokens: result.totalTokens.cacheWrite30mInputTokens, cacheWrite12hInputTokens: result.totalTokens.cacheWrite12hInputTokens, usageReported: result.totalTokens.usageReported, providerRequestIds: result.totalTokens.providerRequestIds, pricingRegion: result.totalTokens.pricingRegion, pricingTier: result.totalTokens.pricingTier, pricingRateType: result.totalTokens.pricingRateType })
      finalized = true
      return ok(result)
    } catch {
      // A reservation is retained on ambiguous provider/database failure.
      if (Boolean(budgetRunId) && !finalized && reservedBudgetTokens > 0) { try { await finalizeAiRunBudget(ctx.orgId, budgetRunId, reservedBudgetTokens, 'failed') } catch { /* preserve the reservation if finalization is ambiguous */ } }
      return serverError('RAG query failed')
    }
  },
})

export const { POST } = handlers
