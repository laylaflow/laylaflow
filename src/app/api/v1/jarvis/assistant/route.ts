import { NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { z } from 'zod'
import { createHandlers, badRequest, forbidden, notFound, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { buildServerAiConfig } from '@/services/ai-orchestrator'
import { finalizeAiRunBudget, reserveAiRunBudget } from '@/services/ai-budget'
import { gateAiModel } from '@/services/ai-model-gate'
import { settlementUsage } from '@/services/agent-run-extensions'
import { resolveProjectOpenAiCredential } from '@/services/project-openai-credential'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson, RequestBodyTooLargeError } from '@/services/http-utils'
import { JARVIS_LIMITS, JarvisActionError } from '@/services/jarvis-assistant'
import { runJarvisTurn } from '@/services/jarvis-assistant-turn'
import { loadMemoryContext, realLayPilotMemoryDeps } from '@/services/laypilot-memory'
import { buildJarvisViewContext, type JarvisViewSummary } from '@/services/jarvis-context'
import { ConversationError, loadHistoryForModel, saveTurn, supabaseConversationStore } from '@/services/laypilot-conversations'

/** Tokens reserved against the organization's daily AI budget for one turn; the turn can never spend more. */
const TURN_BUDGET_TOKENS = 24_000

const BodySchema = z.object({
  message: z.string().trim().min(1).max(JARVIS_LIMITS.maxMessageChars),
  // Only used for a brand-new conversation. A saved conversation (conversationId) is continued from what the
  // server stored, never from what the browser says was said.
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(JARVIS_LIMITS.maxHistoryChars * 2) })).max(40).default([]),
  projectId: z.string().min(1).max(200),
  conversationId: z.string().uuid().optional(),
  // Ids only: the server looks up the rest, inside the project, so the browser cannot inject text.
  context: z.object({
    workflowId: z.string().min(1).max(200).nullish(),
    nodeId: z.string().min(1).max(200).nullish(),
  }).strict().optional(),
}).strict()

const handlers = createHandlers({
  async POST(req, ctx) {
    // Viewers are read-only in the app, and this endpoint spends the organization's AI budget.
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    try {
      const limit = await checkRateLimit(`jarvis-assistant:${ctx.userId}`, 12, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('LayPilot is temporarily unavailable')
    }

    let raw: unknown
    try { raw = await readBoundedRequestJson(req, 64 * 1024) } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ success: false, error: 'Request body exceeds the 64 KiB limit' }, { status: 413 })
      return badRequest('Invalid JSON request body')
    }
    const parsed = BodySchema.safeParse(raw)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid LayPilot message')
    const { message, history, projectId, conversationId, context } = parsed.data

    let credential: Awaited<ReturnType<typeof resolveProjectOpenAiCredential>>
    try {
      // Also proves the project belongs to this organization.
      credential = await resolveProjectOpenAiCredential({ orgId: ctx.orgId, projectId })
    } catch {
      return serviceUnavailable('AI credential lookup is temporarily unavailable')
    }
    if (!credential.ok) {
      if (credential.reason === 'project_not_found') return forbidden('Project not found in your organization')
      if (credential.reason === 'ambiguous') return badRequest('Several OpenAI credentials are connected to this project. Keep one so LayPilot knows which to use.')
      if (credential.reason === 'invalid_credential') return badRequest('The OpenAI credential on this project is not valid.')
      return serviceUnavailable('Connect an OpenAI credential to this project, or configure a local AI endpoint, to use LayPilot.')
    }

    // Continue a saved conversation from the server's copy; a conversation that is not this person's is a 404.
    let turnHistory = history
    if (conversationId) {
      try {
        const stored = await loadHistoryForModel(supabaseConversationStore, ctx.orgId, ctx.userId, conversationId, JARVIS_LIMITS.maxHistoryTurns)
        if (!stored) return notFound('Conversation not found')
        turnHistory = stored
      } catch {
        return serviceUnavailable('LayPilot conversations are temporarily unavailable')
      }
    }

    // What the person is looking at. A failure here never blocks the question.
    let view: Awaited<ReturnType<typeof buildJarvisViewContext>> = null
    if (context?.workflowId) {
      try { view = await buildJarvisViewContext({ projectId, workflowId: context.workflowId, nodeId: context.nodeId }) } catch { view = null }
    }

    // The person's own saved notes, found by keywords with no model call. A failure here never blocks the question.
    let memory: Awaited<ReturnType<typeof loadMemoryContext>> = null
    try { memory = await loadMemoryContext(realLayPilotMemoryDeps(), ctx.orgId, ctx.userId, ctx.role ?? null, message) } catch { memory = null }

    const config = buildServerAiConfig(credential.apiKey, process.env.LAYLAFLOW_JARVIS_MODEL || 'gpt-4o-mini', { temperature: 0.2, maxTokens: JARVIS_LIMITS.maxOutputTokens })
    const budgetRunId = `jarvis-assistant:${crypto.randomUUID()}`
    let budgetOpen = false
    try {
      const gate = await gateAiModel({ orgId: ctx.orgId, provider: config.provider, model: config.model, estimatedInputTokens: Math.ceil(TURN_BUDGET_TOKENS / 2), maxOutputTokens: JARVIS_LIMITS.maxOutputTokens, task: 'agent' })
      if (!gate.ok) return NextResponse.json({ success: false, error: gate.message, code: gate.code }, { status: gate.status })
      const reservation = await reserveAiRunBudget(ctx.orgId, budgetRunId, TURN_BUDGET_TOKENS, { operation: 'jarvis_assistant', provider: config.provider, model: config.model })
      if (!reservation.allowed) return forbidden(reservation.message ?? `Daily AI token budget reached (${reservation.used_tokens.toLocaleString()} of ${reservation.daily_limit.toLocaleString()} tokens reserved). LayPilot is paused until it resets.`)
      budgetOpen = true

      const result = await runJarvisTurn({ orgId: ctx.orgId, userId: ctx.userId, projectId, message, history: turnHistory, viewContext: view?.text ?? null, memory, config, tokenCeiling: TURN_BUDGET_TOKENS, signal: req.signal })
      if (result.usage) {
        await finalizeAiRunBudget(ctx.orgId, budgetRunId, result.usage.totalTokens, 'completed', settlementUsage(result.usage))
      } else {
        // The loop reported no usage (it should always): settle at the reservation rather than leave it open.
        await finalizeAiRunBudget(ctx.orgId, budgetRunId, TURN_BUDGET_TOKENS, 'completed')
      }
      budgetOpen = false

      // Save the turn. The answer already exists and was paid for, so a failed save never turns it into an error.
      let savedConversationId: string | null = conversationId ?? null
      let saveProblem: 'full' | 'failed' | null = null
      try {
        const saved = await saveTurn(supabaseConversationStore, {
          orgId: ctx.orgId, userId: ctx.userId, conversationId: conversationId ?? null, projectId,
          userMessage: message, reply: result.reply, proposals: result.proposals,
        })
        savedConversationId = saved.conversationId
      } catch (error) {
        saveProblem = error instanceof ConversationError && error.code === 'FULL' ? 'full' : 'failed'
        if (saveProblem === 'failed') logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'LayPilot conversation save failed')
      }
      const viewSummary: JarvisViewSummary | null = view?.summary ?? null
      return ok({ reply: result.reply, proposals: result.proposals, truncated: result.truncated, conversationId: savedConversationId, saveProblem, view: viewSummary }, 200)
    } catch (error) {
      if (budgetOpen) {
        // Keep what was reserved unless the provider was never reached; an unknown outcome stays charged.
        try { await finalizeAiRunBudget(ctx.orgId, budgetRunId, TURN_BUDGET_TOKENS, 'failed') } catch { /* retain the reservation if settlement is ambiguous */ }
      }
      if (error instanceof JarvisActionError) return serviceUnavailable(error.message)
      logger.error({ orgId: ctx.orgId, userId: ctx.userId, error }, 'Jarvis assistant turn failed')
      return serverError('LayPilot could not answer right now. Please try again.')
    }
  },
})

export const { POST } = handlers
export const maxDuration = 60
