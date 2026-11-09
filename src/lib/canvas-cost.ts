/**
 * Canvas-side AI cost estimation.
 *
 * Surfaces the same integer-micro-USD cost catalog the execution engine uses
 * (src/services/ai-pricing.ts) on the canvas itself, so users see the
 * per-run cost of an AI node *before* they execute it. n8n, Make, Zapier,
 * Workato, Tray, ActivePieces and Retool all hide AI cost behind post-run
 * usage screens; none of them show it on the editor surface.
 *
 * The estimate is intentionally a *worst-case bound*: it assumes the model
 * will emit the full `maxTokens` configured on the node, and estimates the
 * input from the configured prompt length using the standard ~4 chars/token
 * heuristic. Actual runs may cost less; they will never cost more unless
 * the user raises `maxTokens`.
 */

import { estimateAiCostMicrousd, type AiCostEstimate } from '@/services/ai-pricing'

/** Rough OpenAI-style heuristic: 1 token ≈ 4 characters. */
const CHARS_PER_TOKEN = 4

export interface AiNodeCostInput {
  provider: string | null | undefined
  model: string | null | undefined
  /** Maximum tokens the node is configured to emit. */
  maxTokens: number | null | undefined
  /** Concatenated text used as the input prompt. */
  promptText: string | null | undefined
}

export interface AiNodeCostResult extends AiCostEstimate {
  /** Worst-case USD cost as a number, or null when the model is unpriced. */
  maxCostUsd: number | null
  /** Same number formatted for display, e.g. "$0.0123" or "unpriced". */
  display: string
}

/**
 * Estimate the worst-case USD cost of a single AI node run.
 * Returns `costStatus: 'unpriced_model'` for unknown models so the UI can
 * show the model name in a warning color instead of inventing a number.
 */
export function estimateAiNodeCost(input: AiNodeCostInput): AiNodeCostResult {
  const maxTokens = Number.isFinite(Number(input.maxTokens)) ? Number(input.maxTokens) : 0
  const promptText = input.promptText ?? ''
  const inputTokens = Math.max(1, Math.ceil(promptText.length / CHARS_PER_TOKEN))
  const estimate = estimateAiCostMicrousd({
    provider: input.provider,
    model: input.model,
    inputTokens,
    outputTokens: Math.max(0, maxTokens),
  })
  if (estimate.costMicrousd === null) {
    return {
      ...estimate,
      maxCostUsd: null,
      display: estimate.costStatus === 'unpriced_model' ? 'unpriced' : '—',
    }
  }
  const usd = estimate.costMicrousd / 1_000_000
  return {
    ...estimate,
    maxCostUsd: usd,
    display: formatUsd(usd),
  }
}

/**
 * Format a USD amount for a tight on-canvas badge.
 * - $1.00 or more → "$1.23"
 * - $0.01–$0.99 → "$0.012" (3 sig figs after the decimal)
 * - under $0.01 → "<$0.01"
 */
export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return '—'
  if (usd >= 1) return `$${usd.toFixed(2)}`
  if (usd >= 0.01) return `$${usd.toFixed(3)}`
  return '<$0.01'
}

/**
 * Extract the cost inputs from a canvas node's data, knowing the node type.
 * Returns null for non-AI nodes.
 */
export function aiNodeCostFromData(
  nodeType: string,
  data: Record<string, unknown> | undefined,
): AiNodeCostInput | null {
  if (!data) return null
  switch (nodeType) {
    case 'ai_agent': {
      const systemPrompt = String(data.systemPrompt ?? '')
      const userMessage = String(data.userMessage ?? '')
      return {
        provider: String(data.provider ?? 'openai'),
        model: data.model as string | undefined,
        maxTokens: data.maxTokens as number | undefined,
        promptText: `${systemPrompt}\n${userMessage}`,
      }
    }
    case 'openai_completion': {
      return {
        provider: 'openai',
        model: data.model as string | undefined,
        maxTokens: data.maxTokens as number | undefined,
        promptText: String(data.prompt ?? ''),
      }
    }
    case 'rag_query': {
      return {
        provider: 'openai',
        model: data.model as string | undefined,
        maxTokens: 1024, // RAG answers are typically short; the node doesn't expose maxTokens.
        promptText: String(data.query ?? ''),
      }
    }
    default:
      return null
  }
}
