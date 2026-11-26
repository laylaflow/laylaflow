/** Form helpers for the model tiers settings card. Free of server code. */
import { AI_TIERS, AI_TIER_PROVIDERS, type AiTier, type AiTierMapping, type AiTierProvider } from '@/lib/ai-tier-constants'

export type TierForm = Record<AiTierProvider, Record<AiTier, string>>

export function emptyTierForm(): TierForm {
  const form = {} as TierForm
  for (const provider of AI_TIER_PROVIDERS) form[provider] = { fast: '', balanced: '', reasoning: '' }
  return form
}

export function formFromMapping(mapping: AiTierMapping | null | undefined): TierForm {
  const form = emptyTierForm()
  for (const provider of AI_TIER_PROVIDERS) for (const tier of AI_TIERS) form[provider][tier] = mapping?.[provider]?.[tier] ?? ''
  return form
}

/** Only the tiers that have a model; empty providers are left out. */
export function mappingFromForm(form: TierForm): AiTierMapping {
  const mapping: AiTierMapping = {}
  for (const provider of AI_TIER_PROVIDERS) {
    const tiers: Partial<Record<AiTier, string>> = {}
    for (const tier of AI_TIERS) if (form[provider][tier]) tiers[tier] = form[provider][tier]
    if (Object.keys(tiers).length > 0) mapping[provider] = tiers
  }
  return mapping
}

export function sameForm(a: TierForm, b: TierForm): boolean {
  return AI_TIER_PROVIDERS.every(provider => AI_TIERS.every(tier => a[provider][tier] === b[provider][tier]))
}
