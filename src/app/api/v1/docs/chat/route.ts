import { NextRequest, NextResponse } from 'next/server'
import { getDocsAsContext, searchDocs } from '@/lib/docs-knowledge-base'
import { buildServerAiConfig, completeText } from '@/services/ai-orchestrator'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited, serviceUnavailable, tryGetSessionContext } from '@/lib/api-handler'
import { gateAiModel } from '@/services/ai-model-gate'
import { reserveAiRunBudget, finalizeAiRunBudget } from '@/services/ai-budget'
import { readBoundedRequestJson } from '@/services/http-utils'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'

/**
 * POST /api/v1/docs/chat
 *
 * AI chatbot that answers questions about LaylaFlow's features, API,
 * and troubleshooting. Uses the existing AI orchestrator with a system
 * prompt that includes LaylaFlow's built-in documentation.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { question: "How do I import a workflow from another workflow tool?" }
 *
 * Returns:
 *   { answer: "...", sources: ["workflow-import", "getting-started"] }
 *
 * Who gets what:
 *   - Anyone: the best matching help article from the built-in docs. No AI, no cost.
 *   - Signed in: an AI answer. It counts against the person's organization's AI budget
 *     (daily and monthly plan cap) and its model policy, like every other AI feature,
 *     and is limited to 10 questions a minute per person.
 * Anonymous requests are limited to 10 a minute per address, which only protects the search.
 */

const SYSTEM_PROMPT = `You are LaylaFlow's AI documentation assistant. You answer questions about LaylaFlow's features, API, and troubleshooting based on the documentation below.

If the question is about a feature LaylaFlow doesn't have, say so honestly. Don't invent features.

Keep answers concise (2-4 sentences) and actionable. If the user asks "how do I...", give step-by-step instructions.

Here is LaylaFlow's documentation:

`

const MAX_QUESTION_CHARS = 500
const DOCS_CHAT_LIMIT = 10
const DOCS_CHAT_WINDOW_MS = 60_000

export async function POST(req: NextRequest) {
  const session = await tryGetSessionContext(req)

  // Signed-in people are limited per person and fail closed, because their questions spend AI
  // budget. Everyone else is limited per address; the static search costs nothing, so a limiter
  // outage does not block it.
  if (session) {
    try {
      const rate = await checkRateLimit(`docs-chat:user:${session.userId}`, DOCS_CHAT_LIMIT, DOCS_CHAT_WINDOW_MS)
      if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    } catch (err) {
      logger.error({ err }, 'Docs chat rate limiter unavailable')
      return serviceUnavailable('Docs assistant is temporarily unavailable')
    }
  } else {
    const ip = getClientIp(req.headers)
    try {
      const rate = await checkRateLimit(`docs-chat:${ip}`, DOCS_CHAT_LIMIT, DOCS_CHAT_WINDOW_MS)
      if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    } catch (err) {
      logger.warn({ err, ip }, 'Docs chat rate limiter unavailable; serving the static answer only')
    }
  }

  // Parse body.
  let body: unknown
  try {
    body = await readBoundedRequestJson(req, 16 * 1024)
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid or oversized JSON body' }, { status: 400 })
  }

  const question = typeof (body as Record<string, unknown>)?.question === 'string'
    ? (body as Record<string, unknown>).question as string
    : ''

  if (!question.trim()) {
    return NextResponse.json({ success: false, error: 'Question is required' }, { status: 400 })
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return NextResponse.json({ success: false, error: `Question must be ${MAX_QUESTION_CHARS} characters or fewer` }, { status: 400 })
  }

  // Find relevant docs for the sources list.
  const sources = searchDocs(question, 5).map(d => d.id)

  const staticAnswer = (notice?: string) => {
    const topDoc = searchDocs(question, 1)[0]
    return NextResponse.json({
      success: true,
      answer: topDoc?.content ?? 'I could not find documentation for that question. Try asking about getting started, the canvas, nodes, billing, or troubleshooting.',
      sources: topDoc ? [topDoc.id] : [],
      aiPowered: false,
      ...(notice ? { notice } : {}),
    })
  }

  // Docs chat has no project credential context. A platform key is available only
  // when explicitly enabled for a single-tenant deployment; a configured local
  // AI endpoint is also an explicit server-side choice.
  const localAiConfigured = Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL?.trim())
  const platformKey = process.env.ALLOW_PLATFORM_ENV_CREDENTIALS === 'true' ? process.env.OPENAI_API_KEY || '' : ''
  const apiKey = localAiConfigured ? '' : platformKey
  if (!session || (!localAiConfigured && !apiKey)) return staticAnswer()

  // Call the AI with the docs as context, inside the organization's budget and model policy.
  const config = buildServerAiConfig(apiKey, 'gpt-4o-mini', { temperature: 0.2, maxTokens: 300 })
  const systemPrompt = SYSTEM_PROMPT + getDocsAsContext()
  const budgetRunId = `docs-chat:${crypto.randomUUID()}`
  const estimatedInputTokens = Math.ceil((systemPrompt.length + question.length) / 3)
  const maxOutputTokens = 300
  const reservedTokens = estimatedInputTokens + maxOutputTokens
  let finalized = false
  try {
    const gate = await gateAiModel({ orgId: session.orgId, provider: config.provider, model: config.model, estimatedInputTokens, maxOutputTokens, task: 'docs_chat' })
    if (!gate.ok) return staticAnswer(gate.message)
    const reservation = await reserveAiRunBudget(session.orgId, budgetRunId, reservedTokens, { operation: 'docs_chat', provider: config.provider, model: config.model })
    if (!reservation.allowed) return staticAnswer(reservation.message ?? 'Your organization has reached its AI token budget, so this is the matching help article instead of an AI answer.')

    const completion = await completeText({ config: { ...config, maxTokens: maxOutputTokens }, systemPrompt, userMessage: question })
    const usage = completion.usage
    await finalizeAiRunBudget(session.orgId, budgetRunId, usage.totalTokens, 'completed', {
      inputTokens: usage.promptTokens, outputTokens: usage.completionTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens, cacheWrite5mInputTokens: usage.cacheWrite5mInputTokens, cacheWrite1hInputTokens: usage.cacheWrite1hInputTokens,
      cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens, cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens,
      usageReported: usage.usageReported, providerRequestIds: usage.providerRequestIds,
      pricingRegion: usage.pricingRegion, pricingTier: usage.pricingTier, pricingRateType: usage.pricingRateType,
    })
    finalized = true

    logger.info({ question: question.slice(0, 100), sources }, 'Docs chat: answered')
    return NextResponse.json({ success: true, answer: completion.content, sources, aiPowered: true })
  } catch (error) {
    logger.error({ error }, 'Docs chat: AI call failed')
    if (!finalized) {
      try { await finalizeAiRunBudget(session.orgId, budgetRunId, reservedTokens, 'failed') } catch { /* keep the reservation if settling is unclear */ }
    }
    return staticAnswer()
  }
}
