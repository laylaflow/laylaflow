/**
 * Versioned first-party USD token price catalog.
 *
 * Prices are USD per 1,000,000 tokens for standard API inference, excluding tax,
 * negotiated discounts, regional/priority multipliers, cached-token discounts,
 * and third-party cloud-provider markups. Unknown models are intentionally NOT
 * guessed: costMicrousd is null until the catalog explicitly prices the model.
 *
 * Reviewed: 2026-11-04. Sources:
 * - https://developers.openai.com/api/docs/pricing
 * - https://platform.claude.com/docs/en/about-claude/pricing
 * - https://ai.google.dev/gemini-api/docs/pricing
 *
 * Gemini: output price includes thinking tokens, so callers must pass
 * candidatesTokenCount + thoughtsTokenCount as output tokens. Gemini models whose
 * published price changes on a scheduled date (gemini-4-argon, gemini-3.8-flash,
 * gemini-3.6-flash) are intentionally left unpriced until the catalog is reviewed
 * for a single stable rate.
 */
export const AI_PRICING_CATALOG_VERSION = 'flowpilot-usd-standard-2026-11-04-v3'
export const AI_PRICING_CATALOG_REVIEWED_AT = '2026-11-04'
export const AI_PRICING_SOURCES = {
  openai: 'https://developers.openai.com/api/docs/pricing',
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  gemini: 'https://ai.google.dev/gemini-api/docs/pricing',
} as const

export interface TokenPrice {
  inputUsdPerMillion: number
  outputUsdPerMillion: number
  source: keyof typeof AI_PRICING_SOURCES
  longContextThreshold?: number
  longContextInputUsdPerMillion?: number
  longContextOutputUsdPerMillion?: number
  cachedInputUsdPerMillion?: number
  cacheWrite5mInputUsdPerMillion?: number
  cacheWrite1hInputUsdPerMillion?: number
  longContextCachedInputUsdPerMillion?: number
  longContextCacheWrite5mInputUsdPerMillion?: number
  longContextCacheWrite1hInputUsdPerMillion?: number
}

// Exact model IDs/aliases only. We deliberately avoid prefix matching because
// fine-tuned, regional, batch, and future model IDs may have different prices.
const TOKEN_PRICES: Readonly<Record<string, TokenPrice>> = Object.freeze({
  'openai:gpt-6-luna': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.01, cacheWrite5mInputUsdPerMillion: 0.125, cacheWrite1hInputUsdPerMillion: 0.25, longContextThreshold: 272_000, longContextInputUsdPerMillion: 0.2, longContextOutputUsdPerMillion: 0.75, longContextCachedInputUsdPerMillion: 0.02, longContextCacheWrite5mInputUsdPerMillion: 0.25, longContextCacheWrite1hInputUsdPerMillion: 0.5, source: 'openai' },
  'openai:gpt-4o': { inputUsdPerMillion: 2.5, outputUsdPerMillion: 10, source: 'openai' },
  'openai:gpt-4o-2024-08-06': { inputUsdPerMillion: 2.5, outputUsdPerMillion: 10, source: 'openai' },
  'openai:gpt-4o-2024-11-20': { inputUsdPerMillion: 2.5, outputUsdPerMillion: 10, source: 'openai' },
  'openai:gpt-4o-mini': { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6, source: 'openai' },
  'openai:gpt-4o-mini-2024-07-18': { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6, source: 'openai' },
  'openai:gpt-4.1-mini': { inputUsdPerMillion: 0.4, outputUsdPerMillion: 1.6, source: 'openai' },
  'openai:gpt-4.1-mini-2025-04-14': { inputUsdPerMillion: 0.4, outputUsdPerMillion: 1.6, source: 'openai' },
  'openai:text-embedding-3-small': { inputUsdPerMillion: 0.02, outputUsdPerMillion: 0, source: 'openai' },
  'openai:text-embedding-3-large': { inputUsdPerMillion: 0.13, outputUsdPerMillion: 0, source: 'openai' },
  'openai:text-embedding-ada-002': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0, source: 'openai' },
  'anthropic:claude-sonnet-5-5': { inputUsdPerMillion: 2, outputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.2, cacheWrite5mInputUsdPerMillion: 2.5, cacheWrite1hInputUsdPerMillion: 4, source: 'anthropic' },
  'anthropic:claude-haiku-5-5': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.01, cacheWrite5mInputUsdPerMillion: 0.125, cacheWrite1hInputUsdPerMillion: 0.2, longContextThreshold: 100_000, longContextInputUsdPerMillion: 0.5, longContextOutputUsdPerMillion: 2.5, longContextCachedInputUsdPerMillion: 0.05, longContextCacheWrite5mInputUsdPerMillion: 0.625, longContextCacheWrite1hInputUsdPerMillion: 1, source: 'anthropic' },
  'anthropic:claude-sonnet-5': { inputUsdPerMillion: 2, outputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.2, cacheWrite5mInputUsdPerMillion: 2.5, cacheWrite1hInputUsdPerMillion: 4, source: 'anthropic' },
  'anthropic:claude-sonnet-4-6': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.3, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-opus-5-5': { inputUsdPerMillion: 4, outputUsdPerMillion: 20, cachedInputUsdPerMillion: 0.4, cacheWrite5mInputUsdPerMillion: 5, cacheWrite1hInputUsdPerMillion: 8, source: 'anthropic' },
  'anthropic:claude-sonnet-4-20250514': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.30000000000000004, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-sonnet-4-5': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.30000000000000004, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-sonnet-4-5-20250929': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.30000000000000004, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-haiku-4-5': { inputUsdPerMillion: 1, outputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.1, cacheWrite5mInputUsdPerMillion: 1.25, cacheWrite1hInputUsdPerMillion: 2, source: 'anthropic' },
  'anthropic:claude-haiku-4-5-20251001': { inputUsdPerMillion: 1, outputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.1, cacheWrite5mInputUsdPerMillion: 1.25, cacheWrite1hInputUsdPerMillion: 2, source: 'anthropic' },
  'anthropic:claude-opus-4-5': { inputUsdPerMillion: 5, outputUsdPerMillion: 25, cachedInputUsdPerMillion: 0.5, cacheWrite5mInputUsdPerMillion: 6.25, cacheWrite1hInputUsdPerMillion: 10, source: 'anthropic' },
  'gemini:gemini-3.5-flash-lite': { inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5, source: 'gemini' },
  'gemini:gemini-3.1-flash-lite': { inputUsdPerMillion: 0.25, outputUsdPerMillion: 1.5, source: 'gemini' },
  'gemini:gemini-3.1-pro-preview': { inputUsdPerMillion: 2, outputUsdPerMillion: 12, longContextThreshold: 200000, longContextInputUsdPerMillion: 4, longContextOutputUsdPerMillion: 18, source: 'gemini' },
  'anthropic:claude-opus-4-5-20251101': { inputUsdPerMillion: 5, outputUsdPerMillion: 25, cachedInputUsdPerMillion: 0.5, cacheWrite5mInputUsdPerMillion: 6.25, cacheWrite1hInputUsdPerMillion: 10, source: 'anthropic' },
})

export type AiCostStatus = 'priced' | 'unpriced_model' | 'usage_incomplete'

export interface AiCostEstimate {
  costMicrousd: number | null
  pricingVersion: string
  costStatus: AiCostStatus
}

function getPrice(provider: string | null | undefined, model: string | null | undefined): TokenPrice | null {
  if (!provider || !model) return null
  return TOKEN_PRICES[`${provider.trim().toLowerCase()}:${model.trim()}`] ?? null
}

/**
 * Calculate standard-rate token cost in integer micro-USD (1 USD = 1,000,000
 * micro-USD). No floating-point dollars are persisted. A null result means the
 * run must be visibly marked unpriced rather than inventing a number.
 */
export function estimateAiCostMicrousd(params: {
  provider: string | null | undefined
  model: string | null | undefined
  inputTokens: number | null | undefined
  outputTokens: number | null | undefined
  cacheReadInputTokens?: number | null
  cacheWrite5mInputTokens?: number | null
  cacheWrite1hInputTokens?: number | null
  embeddingModel?: string | null
  embeddingTokens?: number | null
}): AiCostEstimate {
  const { provider, model, inputTokens, outputTokens, embeddingModel, embeddingTokens } = params
  const cacheRead = params.cacheReadInputTokens ?? 0
  const cacheWrite5m = params.cacheWrite5mInputTokens ?? 0
  const cacheWrite1h = params.cacheWrite1hInputTokens ?? 0
  const version = AI_PRICING_CATALOG_VERSION
  const counters = [inputTokens, outputTokens, cacheRead, cacheWrite5m, cacheWrite1h]
  if (counters.some(value => !Number.isSafeInteger(value) || Number(value) < 0)) {
    return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  }
  const mainPrice = getPrice(provider, model)
  if (!mainPrice || provider === 'local') return { costMicrousd: null, pricingVersion: version, costStatus: 'unpriced_model' }
  // OpenAI prompt_tokens includes cached tokens. Anthropic input_tokens excludes
  // cache reads/writes. Normalize to the same base: uncached + cache categories.
  if (provider === 'openai' && cacheRead > Number(inputTokens)) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  const effectiveInput = provider === 'openai' ? Number(inputTokens) - cacheRead : Number(inputTokens)
  const contextInput = provider === 'anthropic'
    ? Number(inputTokens) + cacheRead + cacheWrite5m + cacheWrite1h
    : Number(inputTokens)
  const longContext = mainPrice.longContextThreshold !== undefined && contextInput > mainPrice.longContextThreshold
  const inputRate = longContext ? mainPrice.longContextInputUsdPerMillion : mainPrice.inputUsdPerMillion
  const outputRate = longContext ? mainPrice.longContextOutputUsdPerMillion : mainPrice.outputUsdPerMillion
  if (inputRate === undefined || outputRate === undefined) return { costMicrousd: null, pricingVersion: version, costStatus: 'unpriced_model' }
  if ((cacheRead > 0 && mainPrice.cachedInputUsdPerMillion === undefined) || (cacheWrite5m > 0 && mainPrice.cacheWrite5mInputUsdPerMillion === undefined) || (cacheWrite1h > 0 && mainPrice.cacheWrite1hInputUsdPerMillion === undefined)) {
    return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  }
  let microUsd = effectiveInput * inputRate + Number(outputTokens) * outputRate
  if (cacheRead > 0) {
    const cacheRate = longContext ? mainPrice.longContextCachedInputUsdPerMillion : mainPrice.cachedInputUsdPerMillion
    if (cacheRate === undefined) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
    microUsd += cacheRead * cacheRate
  }
  const cacheWrite5mRate = longContext ? mainPrice.longContextCacheWrite5mInputUsdPerMillion : mainPrice.cacheWrite5mInputUsdPerMillion
  const cacheWrite1hRate = longContext ? mainPrice.longContextCacheWrite1hInputUsdPerMillion : mainPrice.cacheWrite1hInputUsdPerMillion
  if ((cacheWrite5m > 0 && cacheWrite5mRate === undefined) || (cacheWrite1h > 0 && cacheWrite1hRate === undefined)) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  microUsd += cacheWrite5m * (cacheWrite5mRate || 0)
  microUsd += cacheWrite1h * (cacheWrite1hRate || 0)
  if (embeddingModel !== undefined && embeddingModel !== null) {
    if (!Number.isSafeInteger(embeddingTokens) || Number(embeddingTokens) < 0) {
      return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
    }
    const embeddingPrice = getPrice('openai', embeddingModel)
    if (!embeddingPrice) return { costMicrousd: null, pricingVersion: version, costStatus: 'unpriced_model' }
    microUsd += Number(embeddingTokens) * embeddingPrice.inputUsdPerMillion
  }
  if (!Number.isFinite(microUsd) || microUsd < 0 || microUsd > Number.MAX_SAFE_INTEGER) {
    return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  }
  return { costMicrousd: Math.ceil(microUsd), pricingVersion: version, costStatus: 'priced' }
}
