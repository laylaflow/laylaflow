import { NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { z } from 'zod'
import { createHandlers, badRequest, forbidden, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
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

/** Tokens reserved against the organization's daily AI budget for one turn; the turn can never spend more. */
const TURN_BUDGET_TOKENS = 24_000

const BodySchema = z.object({
  message: z.string().trim().min(1).max(JARVIS_LIMITS.maxMessageChars),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(JARVIS_LIMITS.maxHistoryChars * 2) })).max(40).default([]),
  projectId: z.string().min(1).max(200),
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
    const { message, history, projectId } = parsed.data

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

    const config = buildServerAiConfig(credential.apiKey, process.env.LAYLAFLOW_JARVIS_MODEL || 'gpt-4o-mini', { temperature: 0.2, maxTokens: JARVIS_LIMITS.maxOutputTokens })
    const budgetRunId = `jarvis-assistant:${crypto.randomUUID()}`
    let budgetOpen = false
    try {
      const gate = await gateAiModel({ orgId: ctx.orgId, provider: config.provider, model: config.model, estimatedInputTokens: Math.ceil(TURN_BUDGET_TOKENS / 2), maxOutputTokens: JARVIS_LIMITS.maxOutputTokens, task: 'agent' })
      if (!gate.ok) return NextResponse.json({ success: false, error: gate.message, code: gate.code }, { status: gate.status })
      const reservation = await reserveAiRunBudget(ctx.orgId, budgetRunId, TURN_BUDGET_TOKENS, { operation: 'jarvis_assistant', provider: config.provider, model: config.model })
      if (!reservation.allowed) return forbidden(reservation.message ?? `Daily AI token budget reached (${reservation.used_tokens.toLocaleString()} of ${reservation.daily_limit.toLocaleString()} tokens reserved). LayPilot is paused until it resets.`)
      budgetOpen = true

      const result = await runJarvisTurn({ orgId: ctx.orgId, userId: ctx.userId, projectId, message, history, config, tokenCeiling: TURN_BUDGET_TOKENS, signal: req.signal })
      if (result.usage) {
        await finalizeAiRunBudget(ctx.orgId, budgetRunId, result.usage.totalTokens, 'completed', settlementUsage(result.usage))
      } else {
        // The loop reported no usage (it should always): settle at the reservation rather than leave it open.
        await finalizeAiRunBudget(ctx.orgId, budgetRunId, TURN_BUDGET_TOKENS, 'completed')
      }
      budgetOpen = false
      return ok({ reply: result.reply, proposals: result.proposals, truncated: result.truncated }, 200)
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
