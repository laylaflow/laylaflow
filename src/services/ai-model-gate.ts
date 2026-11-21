import { AiModelPolicyUnavailableError, loadAiModelPolicy } from './ai-model-policy'
import { estimateAiCostMicrousd } from './ai-pricing'
import { checkAiModelTask, getAiEmbeddingMetadata, type AiEmbeddingTask, type AiModelTask, KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS } from './ai-model-catalog'
import { describeRouteRefusal, parsePolicyModelEntry, planModelRoute } from './ai-routing'

/**
 * Policy gate for AI paths that call exactly one model with the organization's
 * own stored credentials (workflow AI nodes, RAG, generate/explain/debug).
 *
 * - No organization policy: task capability and token limits still apply; otherwise the model is unchanged.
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
  task?: AiModelTask
}): Promise<AiModelGateResult> {
  const provider = input.provider.trim().toLowerCase()
  const model = input.model.trim().toLowerCase()
  let policy
  try {
    policy = await loadAiModelPolicy(input.orgId)
  } catch (error) {
    const unavailable = error instanceof AiModelPolicyUnavailableError
    return { ok: false, status: 503, code: 'AI_MODEL_POLICY_UNAVAILABLE', message: unavailable ? 'AI model policy is temporarily unavailable' : 'Unable to evaluate the AI model policy' }
  }
  if (input.task) {
    const taskGate = checkAiModelTask({ ...input, task: input.task })
    if (!taskGate.ok) return { ok: false, status: 403, code: taskGate.code, message: taskGate.message }
  }
  if (!policy) return { ok: true }
  const plan = planModelRoute({
    primary: { provider: input.provider, model: input.model },
    estimatedInputTokens: input.estimatedInputTokens,
    maxOutputTokens: input.maxOutputTokens,
    policy: { ...policy, fallbackEnabled: false, fallbackModels: [] },
    task: input.task,
    hasCredential: () => true,
  })
  if (plan.candidates.length > 0) return { ok: true }
  const refusal = describeRouteRefusal(plan)
  return { ok: false, status: 403, code: refusal.code, message: refusal.message }
}

/**
 * Policy gate for embedding requests (RAG queries, knowledge-base ingestion,
 * workflow RAG nodes, the openai-extra embedding operation and AI custom
 * connectors). Same rules as chat models, against the separate
 * allowedEmbeddingModels list:
 * - no policy, or no embedding list: allowed for verified embedding models; knowledge-base calls additionally require 1,536 dimensions,
 * - a list: the model must be on it (the local provider can never be listed),
 * - a cost ceiling: the model must be priced and the worst-case estimate under it,
 * - unreadable policy: refused (fail closed).
 */
export async function gateEmbeddingModel(input: {
  orgId: string
  provider: string
  model: string
  estimatedTokens: number
  task?: AiEmbeddingTask
}): Promise<AiModelGateResult> {
  const provider = input.provider.trim().toLowerCase()
  const model = input.model.trim().toLowerCase()
  const estimatedTokens = Math.trunc(input.estimatedTokens)
  if (!Number.isSafeInteger(estimatedTokens) || estimatedTokens < 0) return { ok: false, status: 403, code: 'AI_EMBEDDING_TOKEN_ESTIMATE_INVALID', message: 'The estimated embedding token count is invalid.' }
  if (provider !== 'local') {
    const metadata = getAiEmbeddingMetadata(provider, model)
    if (!metadata) return { ok: false, status: 403, code: 'AI_EMBEDDING_MODEL_UNVERIFIED', message: 'This embedding model has no verified input-limit and vector-dimension metadata.' }
    if (input.task === 'knowledge_base' && (!metadata.knowledgeBaseCompatible || metadata.dimensions !== KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS)) return { ok: false, status: 403, code: 'AI_EMBEDDING_DIMENSION_UNSUPPORTED', message: `This embedding model returns ${metadata.dimensions.toLocaleString()} dimensions; LaylaFlow knowledge-base vectors require ${KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS.toLocaleString()}.` }
    if (estimatedTokens > metadata.maxInputTokens) return { ok: false, status: 403, code: 'AI_EMBEDDING_INPUT_LIMIT', message: `This embedding input exceeds the model limit of ${metadata.maxInputTokens.toLocaleString()} tokens.` }
  }
  let policy
  try {
    policy = await loadAiModelPolicy(input.orgId)
  } catch (error) {
    const unavailable = error instanceof AiModelPolicyUnavailableError
    return { ok: false, status: 503, code: 'AI_MODEL_POLICY_UNAVAILABLE', message: unavailable ? 'AI model policy is temporarily unavailable' : 'Unable to evaluate the AI model policy' }
  }
  if (!policy) return { ok: true }
  if (policy.allowedEmbeddingModels != null) {
    const allowed = new Set(policy.allowedEmbeddingModels.map(entry => parsePolicyModelEntry(entry)?.key).filter((key): key is string => Boolean(key)))
    if (!allowed.has(`${provider}:${model}`)) return { ok: false, status: 403, code: 'AI_MODEL_NOT_ALLOWED', message: 'This embedding model is not allowed by your organization\'s AI model policy.' }
  }
  if (policy.maxCostPerRequestMicrousd != null) {
    const cost = provider === 'local' ? null : estimateAiCostMicrousd({ provider, model, inputTokens: estimatedTokens, outputTokens: 0 }).costMicrousd
    if (cost === null) return { ok: false, status: 403, code: 'AI_MODEL_UNPRICED', message: 'This embedding model has no known price, so it cannot be used while a per-request cost ceiling is set.' }
    if (cost > policy.maxCostPerRequestMicrousd) return { ok: false, status: 403, code: 'AI_MODEL_OVER_COST_CEILING', message: 'This request\'s estimated cost exceeds your organization\'s per-request ceiling. Use a cheaper model or a smaller request.' }
  }
  return { ok: true }
}

/**
 * Raised mid-run when the organization's model policy no longer allows the model a run is using
 * (the policy was changed, or became unreadable, after the run started). Carries the same stable
 * code and message the start-of-run gate uses. Never eligible for model fallback.
 */
export class AiModelPolicyRefusedError extends Error {
  readonly code: string
  readonly status: 403 | 503
  constructor(refusal: { status: 403 | 503; code: string; message: string }) {
    super(refusal.message)
    this.name = 'AiModelPolicyRefusedError'
    this.code = refusal.code
    this.status = refusal.status
  }
}

/** Re-reads the policy and throws AiModelPolicyRefusedError when the model is no longer allowed (fail closed). */
export async function assertModelStillAllowed(input: Parameters<typeof gateAiModel>[0]): Promise<void> {
  const verdict = await gateAiModel(input)
  if (!verdict.ok) throw new AiModelPolicyRefusedError(verdict)
}
