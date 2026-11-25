/**
 * Model tiers: Fast, Balanced and Reasoning.
 *
 * An organization maps each tier to a model, per provider (for example
 * Anthropic: Fast = a small model, Reasoning = a large one). An AI step picks a
 * tier and keeps its own provider and API key; the tier only chooses which of
 * that provider's models runs. A step that sets no tier keeps its own model.
 *
 * Tiers never bypass governance. The model a tier resolves to is checked
 * against the organization's AI model policy (allowlist, cost ceiling) and
 * priced exactly like a model chosen by hand.
 */
import { listPricedChatModels } from './ai-pricing'

export const AI_TIERS = ['fast', 'balanced', 'reasoning'] as const
export type AiTier = typeof AI_TIERS[number]

export const AI_TIER_LABELS: Readonly<Record<AiTier, { label: string; description: string }>> = Object.freeze({
  fast: { label: 'Fast', description: 'Low cost. Good for sorting, extracting and short replies.' },
  balanced: { label: 'Balanced', description: 'A good default for most steps.' },
  reasoning: { label: 'Reasoning', description: 'Strongest model. For agents and multi-step decisions.' },
})

/** Providers a tier can be set for. */
export const AI_TIER_PROVIDERS = ['openai', 'anthropic', 'gemini'] as const
export type AiTierProvider = typeof AI_TIER_PROVIDERS[number]

export type AiTierMapping = Partial<Record<AiTierProvider, Partial<Record<AiTier, string>>>>

/**
 * Starting points shown in settings. Only pairings that are clear from the
 * model names are suggested; the organization chooses the rest.
 */
export const SUGGESTED_TIER_MAPPING: Readonly<AiTierMapping> = Object.freeze({
  anthropic: { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', reasoning: 'claude-opus-5-5' },
  openai: { fast: 'gpt-4o-mini', balanced: 'gpt-4o' },
  gemini: { fast: 'gemini-3.5-flash-lite', reasoning: 'gemini-3.1-pro-preview' },
})

export function isAiTier(value: unknown): value is AiTier {
  return typeof value === 'string' && (AI_TIERS as readonly string[]).includes(value)
}

function isTierProvider(value: string): value is AiTierProvider {
  return (AI_TIER_PROVIDERS as readonly string[]).includes(value)
}

/** The priced chat models of one provider, by id. A tier may only point at one of these. */
function pricedModelIds(provider: string): Set<string> {
  return new Set(listPricedChatModels().filter(m => m.provider === provider).map(m => m.model))
}

export type TierMappingResult = { ok: true; mapping: AiTierMapping } | { ok: false; error: string }

/**
 * Validate a mapping from stored or submitted JSON. Unknown providers, unknown
 * tiers and models without a known price are refused, never dropped silently,
 * so an admin sees exactly what was wrong.
 */
export function parseTierMapping(input: unknown): TierMappingResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Tier settings must be an object.' }
  const mapping: AiTierMapping = {}
  for (const [provider, tiers] of Object.entries(input as Record<string, unknown>)) {
    if (!isTierProvider(provider)) return { ok: false, error: `Tiers cannot be set for "${provider}".` }
    if (tiers === null || typeof tiers !== 'object' || Array.isArray(tiers)) return { ok: false, error: `Tiers for ${provider} must be an object.` }
    const priced = pricedModelIds(provider)
    const out: Partial<Record<AiTier, string>> = {}
    for (const [tier, model] of Object.entries(tiers as Record<string, unknown>)) {
      if (!isAiTier(tier)) return { ok: false, error: `Unknown tier "${tier}".` }
      if (model === undefined || model === null || model === '') continue
      if (typeof model !== 'string') return { ok: false, error: `The ${tier} model for ${provider} must be text.` }
      const id = model.trim()
      if (!priced.has(id)) return { ok: false, error: `${id} is not a model LaylaFlow can price for ${provider}, so it cannot be used for a tier.` }
      out[tier] = id
    }
    if (Object.keys(out).length > 0) mapping[provider] = out
  }
  return { ok: true, mapping }
}

export type StepModelSource = 'tier' | 'step'

export interface ResolvedStepModel {
  model: string
  source: StepModelSource
  /** Set when a tier was asked for but not used, so a run can say why. */
  note?: 'tier_not_set_for_provider'
  tier?: AiTier
}

/**
 * Which model a step runs. A step with no tier keeps its own model. A step
 * with a tier uses the organization's model for that tier and the step's
 * provider; when the organization has not set one, the step keeps its own
 * model (never a guess) and the result says so.
 */
export function resolveStepModel(input: {
  provider: string
  stepModel: string
  tier: unknown
  mapping: AiTierMapping | null | undefined
}): ResolvedStepModel {
  if (!isAiTier(input.tier)) return { model: input.stepModel, source: 'step' }
  const provider = input.provider.trim().toLowerCase()
  const mapped = isTierProvider(provider) ? input.mapping?.[provider]?.[input.tier] : undefined
  if (!mapped) return { model: input.stepModel, source: 'step', tier: input.tier, note: 'tier_not_set_for_provider' }
  return { model: mapped, source: 'tier', tier: input.tier }
}
