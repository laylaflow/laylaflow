/**
 * Resolve the model an AI step runs when it asks for a tier.
 *
 * Kept apart from the node executor so the rules (organization setting, policy
 * gate, fail closed) can be tested without calling a provider.
 */
import { gateAiModel } from './ai-model-gate'
import { normalizeAiModelId } from './ai-models'
import { AiTiersUnavailableError, loadTierMapping } from './ai-tier-settings'
import { isAiTier, resolveStepModel } from './ai-tiers'

export type TierResolution =
  | { ok: true; model: string; tier?: string; source: 'step' | 'tier' }
  | { ok: false; code: string; message: string; retryable: boolean }

export async function resolveModelForStep(input: {
  orgId: string | undefined
  provider: string
  stepModel: string
  tier: unknown
  estimatedInputTokens: number
  maxOutputTokens: number
}): Promise<TierResolution> {
  // No tier, or no organization to read settings for: the step keeps its own model.
  if (!isAiTier(input.tier) || !input.orgId) return { ok: true, model: input.stepModel, source: 'step' }
  let mapping
  try { mapping = await loadTierMapping(input.orgId) }
  catch (error) {
    if (error instanceof AiTiersUnavailableError) return { ok: false, code: 'AI_TIERS_UNAVAILABLE', message: 'Model tier settings are temporarily unavailable. The step was not run.', retryable: true }
    throw error
  }
  const resolved = resolveStepModel({ provider: input.provider, stepModel: input.stepModel, tier: input.tier, mapping })
  const model = normalizeAiModelId(input.provider, resolved.model)
  // A tier must never reach a model the organization's policy forbids.
  if (resolved.source === 'tier') {
    const gate = await gateAiModel({ orgId: input.orgId, provider: input.provider, model, estimatedInputTokens: input.estimatedInputTokens, maxOutputTokens: input.maxOutputTokens, task: 'workflow' })
    if (!gate.ok) return { ok: false, code: gate.code, message: `${gate.message} (the ${input.tier} tier uses ${model}).`, retryable: false }
  }
  return { ok: true, model, tier: input.tier, source: resolved.source }
}
