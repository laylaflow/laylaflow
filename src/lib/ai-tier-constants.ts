/**
 * Model tier names, labels and shapes. Free of server code so the step editor
 * and settings screen can use them; the rules live in src/services/ai-tiers.ts.
 */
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

export function isAiTier(value: unknown): value is AiTier {
  return typeof value === 'string' && (AI_TIERS as readonly string[]).includes(value)
}

export function isAiTierProvider(value: string): value is AiTierProvider {
  return (AI_TIER_PROVIDERS as readonly string[]).includes(value)
}

/** Reserved run marker: a manual test run asked to use each provider's Fast model. Set only by the execute route. */
export const TEST_MODELS_MARKER = '__laylaflow_test_models'
