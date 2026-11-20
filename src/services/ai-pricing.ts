import { getAiModelMetadata, type AiModelMetadata } from './ai-model-catalog'
/**
 * Versioned first-party USD token price catalog.
 *
 * Prices are USD per 1,000,000 tokens for standard API inference, including only
 * explicitly cataloged cache token categories. Estimates exclude tax, negotiated
 * discounts, regional/priority multipliers, unmodeled service tiers, and third-party
 * cloud-provider markups. Unknown models are intentionally NOT
 * guessed: costMicrousd is null until the catalog explicitly prices the model.
 *
 * Reviewed: 2026-11-07. Sources:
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
export const AI_PRICING_CATALOG_VERSION = 'flowpilot-usd-standard-2026-11-07-v5'
export const AI_PRICING_CATALOG_REVIEWED_AT = '2026-11-07'
export const AI_PRICING_SOURCES = {
  openai: 'https://developers.openai.com/api/docs/pricing',
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  gemini: 'https://ai.google.dev/gemini-api/docs/pricing',
} as const

export interface AiPricingProfile {
  id: string
  version: string
  /** Exact USD-per-million rates for a negotiated, regional, processing-tier or SKU override. */
  rates: Partial<Omit<TokenPrice, 'source'>>
}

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
  cacheWrite30mInputUsdPerMillion?: number
  cacheWrite12hInputUsdPerMillion?: number
  longContextCachedInputUsdPerMillion?: number
  longContextCacheWrite5mInputUsdPerMillion?: number
  longContextCacheWrite1hInputUsdPerMillion?: number
  longContextCacheWrite30mInputUsdPerMillion?: number
  longContextCacheWrite12hInputUsdPerMillion?: number
}

// Exact model IDs/aliases only. We deliberately avoid prefix matching because
// fine-tuned, regional, batch, and future model IDs may have different prices.
const TOKEN_PRICES: Readonly<Record<string, TokenPrice>> = Object.freeze({
  'openai:gpt-6-astra': { inputUsdPerMillion: 10, outputUsdPerMillion: 50, cachedInputUsdPerMillion: 1, cacheWrite30mInputUsdPerMillion: 12.5, cacheWrite12hInputUsdPerMillion: 25, longContextThreshold: 272_000, longContextInputUsdPerMillion: 20, longContextOutputUsdPerMillion: 75, longContextCachedInputUsdPerMillion: 2, longContextCacheWrite30mInputUsdPerMillion: 25, longContextCacheWrite12hInputUsdPerMillion: 50, source: 'openai' },
  'openai:gpt-6.1-sol': { inputUsdPerMillion: 2, outputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.1, cacheWrite30mInputUsdPerMillion: 2.5, cacheWrite12hInputUsdPerMillion: 5, longContextThreshold: 272_000, longContextInputUsdPerMillion: 4, longContextOutputUsdPerMillion: 15, longContextCachedInputUsdPerMillion: 0.2, longContextCacheWrite30mInputUsdPerMillion: 5, longContextCacheWrite12hInputUsdPerMillion: 10, source: 'openai' },
  'openai:gpt-6.1-terra': { inputUsdPerMillion: 1, outputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.05, cacheWrite30mInputUsdPerMillion: 1.25, cacheWrite12hInputUsdPerMillion: 2.5, longContextThreshold: 272_000, longContextInputUsdPerMillion: 2, longContextOutputUsdPerMillion: 7.5, longContextCachedInputUsdPerMillion: 0.1, longContextCacheWrite30mInputUsdPerMillion: 2.5, longContextCacheWrite12hInputUsdPerMillion: 5, source: 'openai' },
  'openai:gpt-6-luna': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.01, cacheWrite30mInputUsdPerMillion: 0.125, cacheWrite12hInputUsdPerMillion: 0.25, longContextThreshold: 272_000, longContextInputUsdPerMillion: 0.2, longContextOutputUsdPerMillion: 0.75, longContextCachedInputUsdPerMillion: 0.02, longContextCacheWrite30mInputUsdPerMillion: 0.25, longContextCacheWrite12hInputUsdPerMillion: 0.5, source: 'openai' },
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
  'anthropic:claude-sonnet-5-5': { inputUsdPerMillion: 2, outputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.1, cacheWrite5mInputUsdPerMillion: 2.5, cacheWrite1hInputUsdPerMillion: 4, source: 'anthropic' },
  'anthropic:claude-haiku-5-5': { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.01, cacheWrite5mInputUsdPerMillion: 0.125, cacheWrite1hInputUsdPerMillion: 0.2, longContextThreshold: 100_000, longContextInputUsdPerMillion: 0.5, longContextOutputUsdPerMillion: 2.5, longContextCachedInputUsdPerMillion: 0.05, longContextCacheWrite5mInputUsdPerMillion: 0.625, longContextCacheWrite1hInputUsdPerMillion: 1, source: 'anthropic' },
  'anthropic:claude-sonnet-5': { inputUsdPerMillion: 2, outputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.2, cacheWrite5mInputUsdPerMillion: 2.5, cacheWrite1hInputUsdPerMillion: 4, source: 'anthropic' },
  'anthropic:claude-sonnet-4-6': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.3, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-opus-5-5': { inputUsdPerMillion: 4, outputUsdPerMillion: 20, cachedInputUsdPerMillion: 0.2, cacheWrite5mInputUsdPerMillion: 5, cacheWrite1hInputUsdPerMillion: 8, source: 'anthropic' },
  'anthropic:claude-sonnet-4-20250514': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.3, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-sonnet-4-5': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.3, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
  'anthropic:claude-sonnet-4-5-20250929': { inputUsdPerMillion: 3, outputUsdPerMillion: 15, cachedInputUsdPerMillion: 0.3, cacheWrite5mInputUsdPerMillion: 3.75, cacheWrite1hInputUsdPerMillion: 6, source: 'anthropic' },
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

type DecimalRate = { numerator: bigint; decimalPlaces: number }

/** Convert a catalog decimal to an exact base-10 rational without binary float math. */
function decimalRate(value: number): DecimalRate | null {
  if (!Number.isFinite(value) || value < 0) return null
  const raw = String(value)
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(raw)
  if (!match) return null
  const fraction = match[2] || ''
  const exponent = Number(match[3] || 0)
  let numerator = BigInt(match[1] + fraction)
  let decimalPlaces = fraction.length - exponent
  if (decimalPlaces < 0) {
    numerator *= 10n ** BigInt(-decimalPlaces)
    decimalPlaces = 0
  }
  return { numerator, decimalPlaces }
}

/** Sum token × USD-per-million rates and round once, upward, in integer micro-USD. */
function exactCostMicrousd(terms: Array<{ tokens: number; rate: number }>): number | null {
  const parsed = terms.map(term => ({
    tokens: BigInt(term.tokens),
    rate: decimalRate(term.rate),
  }))
  if (parsed.some(term => !term.rate)) return null
  const decimalPlaces = Math.max(0, ...parsed.map(term => term.rate!.decimalPlaces))
  const scale = 10n ** BigInt(decimalPlaces)
  const scaledTotal = parsed.reduce((total, term) => {
    const rate = term.rate!
    return total + term.tokens * rate.numerator * (10n ** BigInt(decimalPlaces - rate.decimalPlaces))
  }, 0n)
  const rounded = (scaledTotal + scale - 1n) / scale
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(rounded)
}

/** Priced chat/completion models (embedding models excluded), for policy validation and UI pickers. */
export function listPricedChatModels(): Array<{ provider: string; model: string; inputUsdPerMillion: number; outputUsdPerMillion: number } & AiModelMetadata> {
  return Object.entries(TOKEN_PRICES)
    .filter(([key]) => !/:text-embedding-/.test(key))
    .map(([key, price]) => {
      const index = key.indexOf(':')
      const provider = key.slice(0, index)
      const model = key.slice(index + 1)
      return { ...getAiModelMetadata(provider, model), provider, model, inputUsdPerMillion: price.inputUsdPerMillion, outputUsdPerMillion: price.outputUsdPerMillion }
    })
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
  cacheWrite30mInputTokens?: number | null
  cacheWrite12hInputTokens?: number | null
  embeddingModel?: string | null
  embeddingTokens?: number | null
  pricingProfile?: AiPricingProfile | null
  embeddingPricingProfile?: AiPricingProfile | null
}): AiCostEstimate {
  const { provider, model, inputTokens, outputTokens, embeddingModel, embeddingTokens } = params
  const cacheRead = params.cacheReadInputTokens ?? 0
  const cacheWrite5m = params.cacheWrite5mInputTokens ?? 0
  const cacheWrite1h = params.cacheWrite1hInputTokens ?? 0
  const cacheWrite30m = params.cacheWrite30mInputTokens ?? 0
  const cacheWrite12h = params.cacheWrite12hInputTokens ?? 0
  const profile = params.pricingProfile ?? null
  const embeddingProfile = params.embeddingPricingProfile ?? null
  const profileValid = (value: AiPricingProfile | null) => !value || (typeof value.id === 'string' && /^[a-zA-Z0-9._:-]{1,100}$/.test(value.id) && typeof value.version === 'string' && /^[a-zA-Z0-9._:-]{1,100}$/.test(value.version) && !!value.rates && typeof value.rates === 'object')
  const profileVersions = [profile, embeddingProfile].filter((value): value is AiPricingProfile => value !== null).map(value => `${value.id}@${value.version}`)
  const version = `${AI_PRICING_CATALOG_VERSION}${profileVersions.length ? `+${profileVersions.join('+')}` : ''}`
  if (!profileValid(profile) || !profileValid(embeddingProfile)) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  const counters = [inputTokens, outputTokens, cacheRead, cacheWrite5m, cacheWrite1h, cacheWrite30m, cacheWrite12h]
  if (counters.some(value => !Number.isSafeInteger(value) || Number(value) < 0)) {
    return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  }
  const catalogPrice = getPrice(provider, model)
  if (!catalogPrice || provider === 'local') return { costMicrousd: null, pricingVersion: version, costStatus: 'unpriced_model' }
  const mainPrice: TokenPrice = profile ? { ...catalogPrice, ...profile.rates } : catalogPrice
  const invalidProfileRate = [profile, embeddingProfile].filter((value): value is AiPricingProfile => value !== null)
    .some(value => Object.values(value.rates).some(rate => typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0))
  if (invalidProfileRate) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  // OpenAI prompt_tokens includes cached tokens. Anthropic input_tokens excludes
  // cache reads/writes. Normalize to the same base: uncached + cache categories.
  if (provider === 'openai' && BigInt(cacheRead) + BigInt(cacheWrite30m) + BigInt(cacheWrite12h) > BigInt(Number(inputTokens))) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  const contextInput = provider === 'anthropic'
    ? BigInt(Number(inputTokens)) + BigInt(cacheRead) + BigInt(cacheWrite5m) + BigInt(cacheWrite1h)
    : BigInt(Number(inputTokens))
  const longContext = mainPrice.longContextThreshold !== undefined && contextInput > BigInt(mainPrice.longContextThreshold)
  if (profile) {
    const requiredProfileRates = ['inputUsdPerMillion','outputUsdPerMillion']
    if (longContext) requiredProfileRates.push('longContextInputUsdPerMillion','longContextOutputUsdPerMillion')
    if (cacheRead > 0) requiredProfileRates.push(longContext ? 'longContextCachedInputUsdPerMillion' : 'cachedInputUsdPerMillion')
    if (cacheWrite5m > 0) requiredProfileRates.push(longContext ? 'longContextCacheWrite5mInputUsdPerMillion' : 'cacheWrite5mInputUsdPerMillion')
    if (cacheWrite1h > 0) requiredProfileRates.push(longContext ? 'longContextCacheWrite1hInputUsdPerMillion' : 'cacheWrite1hInputUsdPerMillion')
    if (cacheWrite30m > 0) requiredProfileRates.push(longContext ? 'longContextCacheWrite30mInputUsdPerMillion' : 'cacheWrite30mInputUsdPerMillion')
    if (cacheWrite12h > 0) requiredProfileRates.push(longContext ? 'longContextCacheWrite12hInputUsdPerMillion' : 'cacheWrite12hInputUsdPerMillion')
    if (requiredProfileRates.some(key => typeof (profile.rates as unknown as Record<string, unknown>)[key] !== 'number')) {
      return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
    }
  }
  const inputRate = longContext ? mainPrice.longContextInputUsdPerMillion : mainPrice.inputUsdPerMillion
  const outputRate = longContext ? mainPrice.longContextOutputUsdPerMillion : mainPrice.outputUsdPerMillion
  if (inputRate === undefined || outputRate === undefined) return { costMicrousd: null, pricingVersion: version, costStatus: 'unpriced_model' }
  if ((cacheRead > 0 && (longContext ? mainPrice.longContextCachedInputUsdPerMillion : mainPrice.cachedInputUsdPerMillion) === undefined)
    || (cacheWrite5m > 0 && (longContext ? mainPrice.longContextCacheWrite5mInputUsdPerMillion : mainPrice.cacheWrite5mInputUsdPerMillion) === undefined)
    || (cacheWrite1h > 0 && (longContext ? mainPrice.longContextCacheWrite1hInputUsdPerMillion : mainPrice.cacheWrite1hInputUsdPerMillion) === undefined)
    || (cacheWrite30m > 0 && (longContext ? mainPrice.longContextCacheWrite30mInputUsdPerMillion : mainPrice.cacheWrite30mInputUsdPerMillion) === undefined)
    || (cacheWrite12h > 0 && (longContext ? mainPrice.longContextCacheWrite12hInputUsdPerMillion : mainPrice.cacheWrite12hInputUsdPerMillion) === undefined)) {
    return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  }
  const terms: Array<{ tokens: number; rate: number }> = [{
    tokens: provider === 'openai' ? Number(inputTokens) - cacheRead - cacheWrite30m - cacheWrite12h : Number(inputTokens),
    rate: inputRate,
  }, {
    tokens: Number(outputTokens),
    rate: outputRate,
  }]
  if (cacheRead > 0) {
    const cacheRate = longContext ? mainPrice.longContextCachedInputUsdPerMillion : mainPrice.cachedInputUsdPerMillion
    if (cacheRate === undefined) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
    terms.push({ tokens: cacheRead, rate: cacheRate })
  }
  const cacheWrite5mRate = longContext ? mainPrice.longContextCacheWrite5mInputUsdPerMillion : mainPrice.cacheWrite5mInputUsdPerMillion
  const cacheWrite1hRate = longContext ? mainPrice.longContextCacheWrite1hInputUsdPerMillion : mainPrice.cacheWrite1hInputUsdPerMillion
  if ((cacheWrite5m > 0 && cacheWrite5mRate === undefined) || (cacheWrite1h > 0 && cacheWrite1hRate === undefined)) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  if (cacheWrite5m > 0) terms.push({ tokens: cacheWrite5m, rate: cacheWrite5mRate! })
  if (cacheWrite1h > 0) terms.push({ tokens: cacheWrite1h, rate: cacheWrite1hRate! })
  const cacheWrite30mRate = longContext ? mainPrice.longContextCacheWrite30mInputUsdPerMillion : mainPrice.cacheWrite30mInputUsdPerMillion
  const cacheWrite12hRate = longContext ? mainPrice.longContextCacheWrite12hInputUsdPerMillion : mainPrice.cacheWrite12hInputUsdPerMillion
  if ((cacheWrite30m > 0 && cacheWrite30mRate === undefined) || (cacheWrite12h > 0 && cacheWrite12hRate === undefined)) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  if (cacheWrite30m > 0) terms.push({ tokens: cacheWrite30m, rate: cacheWrite30mRate! })
  if (cacheWrite12h > 0) terms.push({ tokens: cacheWrite12h, rate: cacheWrite12hRate! })
  if (embeddingModel !== undefined && embeddingModel !== null) {
    if (!Number.isSafeInteger(embeddingTokens) || Number(embeddingTokens) < 0) {
      return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
    }
    const catalogEmbeddingPrice = getPrice('openai', embeddingModel)
    if (!catalogEmbeddingPrice) return { costMicrousd: null, pricingVersion: version, costStatus: 'unpriced_model' }
    if (embeddingProfile && typeof embeddingProfile.rates.inputUsdPerMillion !== 'number') {
      return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
    }
    const embeddingInputRate = embeddingProfile?.rates.inputUsdPerMillion ?? catalogEmbeddingPrice.inputUsdPerMillion
    terms.push({ tokens: Number(embeddingTokens), rate: embeddingInputRate })
  }
  const costMicrousd = exactCostMicrousd(terms)
  if (costMicrousd === null) return { costMicrousd: null, pricingVersion: version, costStatus: 'usage_incomplete' }
  return { costMicrousd, pricingVersion: version, costStatus: 'priced' }
}
