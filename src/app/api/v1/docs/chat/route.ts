import { NextRequest, NextResponse } from 'next/server'
import { getDocsAsContext, searchDocs } from '@/lib/docs-knowledge-base'
import { buildServerAiConfig, completeText } from '@/services/ai-orchestrator'
import { checkRateLimit } from '@/services/rate-limiter'
import { rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'

/**
 * POST /api/v1/docs/chat
 *
 * AI chatbot that answers questions about FlowPilot's features, API,
 * and troubleshooting. Uses the existing AI orchestrator with a system
 * prompt that includes FlowPilot's built-in documentation.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { question: "How do I import a workflow from n8n?" }
 *
 * Returns:
 *   { answer: "...", sources: ["n8n-import", "getting-started"] }
 *
 * Rate-limited: 10 questions per minute per caller IP (the route is
 * deliberately unauthenticated, so there is no user to key the limit on).
 */

const SYSTEM_PROMPT = `You are FlowPilot's AI documentation assistant. You answer questions about FlowPilot's features, API, and troubleshooting based on the documentation below.

If the question is about a feature FlowPilot doesn't have, say so honestly. Don't invent features.

Keep answers concise (2-4 sentences) and actionable. If the user asks "how do I...", give step-by-step instructions.

Here is FlowPilot's documentation:

`

const MAX_QUESTION_CHARS = 500
const DOCS_CHAT_LIMIT = 10
const DOCS_CHAT_WINDOW_MS = 60_000

export async function POST(req: NextRequest) {
  // Rate limit per caller IP. A single global bucket ('docs-chat') let one
  // visitor exhaust everyone's questions, so the key now includes the IP
  // resolved hop-count-aware from the forwarding headers. Fail closed: this
  // endpoint spends AI budget without an authenticated org to bill, so an
  // unavailable limiter must not open the gates (same pattern as /api/auth).
  const ip = getClientIp(req.headers)
  try {
    const rate = await checkRateLimit(`docs-chat:${ip}`, DOCS_CHAT_LIMIT, DOCS_CHAT_WINDOW_MS)
    if (!rate.allowed) {
      return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    }
  } catch (err) {
    logger.error({ err, ip }, 'Docs chat rate limiter unavailable')
    return serviceUnavailable('Docs assistant is temporarily unavailable')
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

  // Check if AI is configured.
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) {
    // Fallback: return the most relevant doc entry as the answer.
    const topDoc = searchDocs(question, 1)[0]
    if (topDoc) {
      return NextResponse.json({
        success: true,
        answer: topDoc.content,
        sources: [topDoc.id],
        aiPowered: false,
      })
    }
    return NextResponse.json({
      success: true,
      answer: 'I could not find documentation for that question. Try asking about getting started, the canvas, nodes, billing, or troubleshooting.',
      sources: [],
      aiPowered: false,
    })
  }

  // Call the AI with the docs as context.
  try {
    const config = buildServerAiConfig(apiKey, 'gpt-4o-mini', { temperature: 0.2, maxTokens: 300 })
    const docsContext = getDocsAsContext()
    const completion = await completeText({
      config,
      systemPrompt: SYSTEM_PROMPT + docsContext,
      userMessage: question,
    })

    logger.info({ question: question.slice(0, 100), sources }, 'Docs chat: answered')

    return NextResponse.json({
      success: true,
      answer: completion.content,
      sources,
      aiPowered: true,
    })
  } catch (error) {
    logger.error({ error }, 'Docs chat: AI call failed')
    // Fallback to static docs.
    const topDoc = searchDocs(question, 1)[0]
    return NextResponse.json({
      success: true,
      answer: topDoc?.content ?? 'I could not answer that question. Please try again later.',
      sources: topDoc ? [topDoc.id] : [],
      aiPowered: false,
    })
  }
}
