import { checkAiModelTask, type AiModelTask } from './ai-model-catalog'
import { estimateAiCostMicrousd } from './ai-pricing'
import { normalizeAiModelId } from './ai-models'
import { isFallbackEligibleError, providerErrorCode } from './llm-provider-error'

/**
 * Governed model routing.
 *
 * An organization may have an AI model policy (see migration 0062). With no
 * policy the caller's chosen model is used exactly as before and there is never
 * an automatic fallback. With a policy:
 *  - the requested model must be on the allowlist (and under the cost ceiling),
 *    otherwise the request is refused; it is never silently rerouted,
 *  - fallback happens only when enabled, only to explicitly listed fallback
 *    models, only to models the price catalog can price, only for transient
 *    provider failures, and never after a tool has already executed,
 *  - budget is reserved separately for every attempt.
 */

export interface AiModelPolicy {
  /** null = any model. */
  allowedModels: string[] | null
  fallbackEnabled: boolean
  fallbackModels: string[]
  /** Worst-case estimated cost of one request in micro-USD, or null for no ceiling. */
  maxCostPerRequestMicrousd: number | null
  /** Embedding models allowed (provider:model). null/undefined = any. */
  allowedEmbeddingModels?: string[] | null
}

export type RouteRole = 'primary' | 'fallback'
export type RouteRejectionReason = 'not_allowed' | 'unpriced' | 'over_cost_ceiling' | 'no_credential' | 'invalid_model' | 'provider_not_permitted' | 'task_incompatible'

export interface RouteCandidate {
  provider: string
  model: string
  role: RouteRole
  estimatedCostMicrousd: number | null
}

export interface RouteRejection {
  provider: string
  model: string
  role: RouteRole
  reason: RouteRejectionReason
  code?: string
  message?: string
}

export interface RoutePlan {
  candidates: RouteCandidate[]
  rejected: RouteRejection[]
}

/** The primary plus at most two fallbacks. */
export const MAX_ROUTE_ATTEMPTS = 3

const KNOWN_PROVIDERS = new Set(['openai', 'anthropic', 'gemini', 'local'])

/**
 * Governed routing may only ever pick OpenAI or Anthropic models. Other providers
 * (Gemini, local) stay known, so they parse and are reported as "not permitted"
 * rather than "invalid", but they can never become a primary or a fallback
 * candidate, whatever a policy says.
 */
export const ROUTING_PROVIDERS: ReadonlySet<string> = new Set(['openai', 'anthropic'])

export function aiModelKey(provider: string, model: string): string {
  const p = provider.trim().toLowerCase()
  return `${p}:${normalizeAiModelId(p, model)}`
}

/** Split and normalize a stored "<provider>:<model>" policy entry. Returns null when malformed. */
export function parsePolicyModelEntry(entry: string): { provider: string; model: string; key: string } | null {
  const index = entry.indexOf(':')
  if (index <= 0) return null
  const provider = entry.slice(0, index).trim().toLowerCase()
  const model = entry.slice(index + 1).trim()
  if (!KNOWN_PROVIDERS.has(provider) || !model) return null
  const normalized = normalizeAiModelId(provider, model)
  return { provider, model: normalized, key: `${provider}:${normalized}` }
}

function estimateRequestCost(provider: string, model: string, inputTokens: number, outputTokens: number): number | null {
  return estimateAiCostMicrousd({ provider, model, inputTokens, outputTokens }).costMicrousd
}

export function planModelRoute(input: {
  primary: { provider: string; model: string }
  estimatedInputTokens: number
  maxOutputTokens: number
  policy: AiModelPolicy | null
  task?: AiModelTask
  hasCredential: (provider: string) => boolean
}): RoutePlan {
  const { policy } = input
  const inputTokens = Math.max(0, Math.trunc(input.estimatedInputTokens))
  const outputTokens = Math.max(0, Math.trunc(input.maxOutputTokens))
  const allowed = policy?.allowedModels ? new Set(policy.allowedModels.map(entry => parsePolicyModelEntry(entry)?.key).filter((key): key is string => Boolean(key))) : null
  const rejected: RouteRejection[] = []

  const evaluate = (provider: string, model: string, role: RouteRole): RouteCandidate | null => {
    const providerKey = provider.trim().toLowerCase()
    const normalized = normalizeAiModelId(providerKey, model)
    const reject = (reason: RouteRejectionReason, code?: string, message?: string) => { rejected.push({ provider: providerKey, model: normalized, role, reason, ...(code ? { code } : {}), ...(message ? { message } : {}) }); return null }
    if (!KNOWN_PROVIDERS.has(providerKey) || !normalized) return reject('invalid_model')
    if (!ROUTING_PROVIDERS.has(providerKey)) return reject('provider_not_permitted')
    if (allowed && !allowed.has(`${providerKey}:${normalized}`)) return reject('not_allowed')
    if (input.task) {
      const taskGate = checkAiModelTask({ provider: providerKey, model: normalized, task: input.task, estimatedInputTokens: inputTokens, maxOutputTokens: outputTokens })
      if (!taskGate.ok) return reject('task_incompatible', taskGate.code, taskGate.message)
    }
    const cost = estimateRequestCost(providerKey, normalized, inputTokens, outputTokens)
    // A fallback must always be priced: switching to a model whose spend cannot
    // be estimated would bypass cost governance. A primary may be unpriced
    // (for example the loopback local provider) unless a cost ceiling is set.
    if (cost === null && (role === 'fallback' || policy?.maxCostPerRequestMicrousd != null)) return reject('unpriced')
    if (cost !== null && policy?.maxCostPerRequestMicrousd != null && cost > policy.maxCostPerRequestMicrousd) return reject('over_cost_ceiling')
    if (!input.hasCredential(providerKey)) return reject('no_credential')
    return { provider: providerKey, model: normalized, role, estimatedCostMicrousd: cost }
  }

  const primary = evaluate(input.primary.provider, input.primary.model, 'primary')
  if (!primary) return { candidates: [], rejected }

  const candidates: RouteCandidate[] = [primary]
  if (policy?.fallbackEnabled) {
    const seen = new Set([`${primary.provider}:${primary.model}`])
    for (const entry of policy.fallbackModels) {
      if (candidates.length >= MAX_ROUTE_ATTEMPTS) break
      const parsed = parsePolicyModelEntry(entry)
      if (!parsed || seen.has(parsed.key)) continue
      seen.add(parsed.key)
      const candidate = evaluate(parsed.provider, parsed.model, 'fallback')
      if (candidate) candidates.push(candidate)
    }
  }
  return { candidates, rejected }
}

/** Human-readable, non-sensitive explanation for a refused primary model. */
export function describeRouteRefusal(plan: RoutePlan): { code: string; message: string } {
  const primaryRejection = plan.rejected.find(item => item.role === 'primary')
  if (primaryRejection?.code && primaryRejection.message) return { code: primaryRejection.code, message: primaryRejection.message }
  const reason = primaryRejection?.reason
  switch (reason) {
    case 'not_allowed': return { code: 'AI_MODEL_NOT_ALLOWED', message: 'This model is not allowed by your organization\'s AI model policy.' }
    case 'unpriced': return { code: 'AI_MODEL_UNPRICED', message: 'This model has no known price, so it cannot be used while a per-request cost ceiling is set.' }
    case 'over_cost_ceiling': return { code: 'AI_MODEL_OVER_COST_CEILING', message: 'This request\'s estimated cost exceeds your organization\'s per-request ceiling. Use a cheaper model or a smaller request.' }
    case 'no_credential': return { code: 'AI_MODEL_NO_CREDENTIAL', message: 'No credential is available for this model\'s provider.' }
    case 'provider_not_permitted': return { code: 'AI_MODEL_PROVIDER_NOT_PERMITTED', message: 'Model routing only supports OpenAI and Anthropic models. Choose one of those.' }
    default: return { code: 'AI_MODEL_INVALID', message: 'The requested model is not valid.' }
  }
}

export interface RouteAttempt {
  provider: string
  model: string
  role: RouteRole
  outcome: 'succeeded' | 'failed' | 'skipped_budget'
  code?: string
}

export class RouteExhaustedError extends Error {
  readonly attempts: RouteAttempt[]
  readonly cause: unknown
  /** True when the last failure was the daily budget refusing a fallback attempt. */
  readonly budgetBlocked: boolean
  constructor(attempts: RouteAttempt[], cause: unknown, budgetBlocked: boolean) {
    super(budgetBlocked ? 'No further model attempt could be budgeted' : 'All permitted model attempts failed')
    this.name = 'RouteExhaustedError'
    this.attempts = attempts
    this.cause = cause
    this.budgetBlocked = budgetBlocked
  }
}

/**
 * Run `attempt` against each planned candidate until one succeeds.
 *
 * `reserve` must reserve budget for that attempt BEFORE any provider request and
 * return false when the budget refuses. `finalizeFailed` must settle a failed
 * attempt's reservation. A successful attempt's reservation is left for the
 * caller to finalize with real usage (it knows the token counts).
 */
export async function runWithModelRoute<T>(params: {
  plan: RoutePlan
  attempt: (candidate: RouteCandidate, attemptIndex: number) => Promise<T>
  reserve: (candidate: RouteCandidate, attemptIndex: number) => Promise<boolean>
  finalizeFailed: (candidate: RouteCandidate, attemptIndex: number, error: unknown) => Promise<void>
}): Promise<{ result: T; used: RouteCandidate; usedIndex: number; attempts: RouteAttempt[] }> {
  const attempts: RouteAttempt[] = []
  let lastError: unknown = new Error('No route candidates')
  for (let index = 0; index < params.plan.candidates.length; index += 1) {
    const candidate = params.plan.candidates[index]
    const base = { provider: candidate.provider, model: candidate.model, role: candidate.role }
    if (!(await params.reserve(candidate, index))) {
      attempts.push({ ...base, outcome: 'skipped_budget', code: 'AI_DAILY_BUDGET_EXCEEDED' })
      throw new RouteExhaustedError(attempts, lastError, true)
    }
    try {
      const result = await params.attempt(candidate, index)
      attempts.push({ ...base, outcome: 'succeeded' })
      return { result, used: candidate, usedIndex: index, attempts }
    } catch (error) {
      lastError = error
      attempts.push({ ...base, outcome: 'failed', code: providerErrorCode(error) })
      try { await params.finalizeFailed(candidate, index, error) } catch { /* settlement problems must not mask the model failure */ }
      const hasNext = index + 1 < params.plan.candidates.length
      if (!hasNext || !isFallbackEligibleError(error)) throw new RouteExhaustedError(attempts, error, false)
    }
  }
  throw new RouteExhaustedError(attempts, lastError, false)
}
