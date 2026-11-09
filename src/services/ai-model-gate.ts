import { AiModelPolicyUnavailableError, loadAiModelPolicy } from './ai-model-policy'
import { describeRouteRefusal, planModelRoute } from './ai-routing'

/**
 * Policy gate for AI paths that call exactly one model with the organization's
 * own stored credentials (workflow AI nodes, RAG, generate/explain/debug).
 *
 * - No policy: allowed, model unchanged (legacy behaviour).
 * - Policy present: the model must be allowed, priced when a ceiling is set and
 *   under the ceiling. It is refused, never rerouted: these paths have no
 *   automatic fallback, so a policy can only narrow what runs.
 * - Policy unreadable: refused (fail closed).
 * Credential availability is not judged here; the caller reports that itself.
 */
export type AiModelGateResult =
  | { ok: true }
  | { ok: false; status: 403 | 503; code: string; message: string }

export async function gateAiModel(input: {
  orgId: string
  provider: string
  model: string
  estimatedInputTokens: number
  maxOutputTokens: number
}): Promise<AiModelGateResult> {
  let policy
  try {
    policy = await loadAiModelPolicy(input.orgId)
  } catch (error) {
    const unavailable = error instanceof AiModelPolicyUnavailableError
    return { ok: false, status: 503, code: 'AI_MODEL_POLICY_UNAVAILABLE', message: unavailable ? 'AI model policy is temporarily unavailable' : 'Unable to evaluate the AI model policy' }
  }
  if (!policy) return { ok: true }
  const plan = planModelRoute({
    primary: { provider: input.provider, model: input.model },
    estimatedInputTokens: input.estimatedInputTokens,
    maxOutputTokens: input.maxOutputTokens,
    policy: { ...policy, fallbackEnabled: false, fallbackModels: [] },
    hasCredential: () => true,
  })
  if (plan.candidates.length > 0) return { ok: true }
  const refusal = describeRouteRefusal(plan)
  return { ok: false, status: 403, code: refusal.code, message: refusal.message }
}
