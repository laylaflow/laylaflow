import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { estimateAiCostMicrousd, type AiPricingProfile } from './ai-pricing'
import { normalizeAiModelId } from './ai-models'
import { MEMORY_RECALL_BUDGET_CHARS, TOOL_BUDGET_CHARS_EACH, TOOL_DEFAULT_ITERATIONS, TOOL_MAX_ITERATIONS, readToolBindings } from '@/lib/sub-nodes'
import { getAiMonthlyUsage, getAiMonthStart, aiMonthlyMessage } from '@/lib/plan-limits'
import { AGENT_TRAINING_PROMPT_OVERHEAD_CHARS, readAgentTrainingExamples } from '@/lib/agent-training'
import { AGENT_SKILL_DESCRIPTION_MAX_CHARS, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_NAME_MAX_CHARS, AGENT_SKILL_PROMPT_OVERHEAD_CHARS, readAgentSkillIds } from '@/lib/agent-skill-utils'
import { AGENT_VERIFICATION_PROMPT_OVERHEAD_CHARS } from '@/lib/agent-profile'

export interface AiBudgetReservationResult {
  allowed: boolean
  daily_limit: number
  used_tokens: number
  remaining_tokens: number
  /** Set when the plan's monthly AI cap, not the daily budget, refused the request. Plain words for the person. */
  reason?: 'monthly_plan'
  message?: string
}

/** A conservative per-call input estimate plus total output reservation for a workflow AI node. */
export interface WorkflowAiNodeTokenEstimate {
  estimatedInputTokens: number
  maxOutputTokens: number
  maxOutputTokensPerCall: number
  rounds: number
}

/** Estimate the per-call prompt and aggregate output for an AI node. */
export function estimateWorkflowAiNodeTokenEstimate(nodeType: string, nodeData: Record<string, unknown>, context: Record<string, unknown>): WorkflowAiNodeTokenEstimate | null {
  const normalizedType = nodeType === 'ai_agent' && nodeData.knowledgeBaseId !== undefined ? 'rag_query' : nodeType
  if (!['ai_agent', 'openai_completion', 'rag_query', 'format_social'].includes(normalizedType)) return null

  // A step with Tool sub-nodes runs a loop: each round re-sends the prompt and the tool definitions.
  const toolCount = normalizedType === 'ai_agent' ? readToolBindings(nodeData.toolBindings).length : 0
  const rounds = toolCount > 0 ? Math.max(1, Math.min(TOOL_MAX_ITERATIONS, Math.trunc(Number(nodeData.maxIterations ?? TOOL_DEFAULT_ITERATIONS)) || TOOL_DEFAULT_ITERATIONS)) : 1
  const maxOutputPerRound = Math.max(1, Math.min(128_000, Math.trunc(Number(nodeData.maxTokens ?? (normalizedType === 'rag_query' ? 2048 : 2048)) || 2048)))
  let inputChars = 0
  try {
    const input = normalizedType === 'rag_query'
      ? {
          query: nodeData.query ?? nodeData.userMessage ?? nodeData.prompt ?? '',
          systemPrompt: nodeData.systemPrompt ?? '',
          ...(nodeType === 'ai_agent' ? {
            agentProfile: {
              role: typeof nodeData.agentRole === 'string' ? nodeData.agentRole.slice(0, 500) : '',
              objective: typeof nodeData.agentObjective === 'string' ? nodeData.agentObjective.slice(0, 1500) : '',
              guidelines: typeof nodeData.agentGuidelines === 'string' ? nodeData.agentGuidelines.slice(0, 3000) : '',
              successCriteria: typeof nodeData.agentSuccessCriteria === 'string' ? nodeData.agentSuccessCriteria.slice(0, 1500) : '',
            },
            trainingExamples: readAgentTrainingExamples(nodeData.agentTrainingExamples),
            agentSkillIds: readAgentSkillIds(nodeData.agentSkillIds),
          } : {}),
          context,
        }
      : normalizedType === 'format_social'
        ? { prompt: nodeData.input ?? nodeData.prompt ?? '', context, structuredSocialSchema: 'x_post, linkedin_post, instagram_caption, aspect_ratio_warning' }
        : {
          systemPrompt: nodeData.systemPrompt ?? '',
          ...(normalizedType === 'ai_agent' ? {
            agentProfile: {
              role: typeof nodeData.agentRole === 'string' ? nodeData.agentRole.slice(0, 500) : '',
              objective: typeof nodeData.agentObjective === 'string' ? nodeData.agentObjective.slice(0, 1500) : '',
              guidelines: typeof nodeData.agentGuidelines === 'string' ? nodeData.agentGuidelines.slice(0, 3000) : '',
              successCriteria: typeof nodeData.agentSuccessCriteria === 'string' ? nodeData.agentSuccessCriteria.slice(0, 1500) : '',
            },
            trainingExamples: readAgentTrainingExamples(nodeData.agentTrainingExamples),
            agentSkillIds: readAgentSkillIds(nodeData.agentSkillIds),
          } : {}),
          prompt: nodeData.prompt ?? nodeData.userMessage ?? '',
          context,
        }
    inputChars = JSON.stringify(input).length
    if (nodeType === 'ai_agent' && typeof nodeData.agentSuccessCriteria === 'string' && nodeData.agentSuccessCriteria.trim().length > 0) inputChars += AGENT_VERIFICATION_PROMPT_OVERHEAD_CHARS
    if (nodeType === 'ai_agent' && readAgentTrainingExamples(nodeData.agentTrainingExamples).length > 0) inputChars += AGENT_TRAINING_PROMPT_OVERHEAD_CHARS
    if (nodeType === 'ai_agent') {
      const skillCount = readAgentSkillIds(nodeData.agentSkillIds).length
      if (skillCount > 0) inputChars += AGENT_SKILL_PROMPT_OVERHEAD_CHARS + skillCount * (AGENT_SKILL_INSTRUCTIONS_MAX_CHARS + AGENT_SKILL_NAME_MAX_CHARS + AGENT_SKILL_DESCRIPTION_MAX_CHARS + 50)
    }
    if (normalizedType === 'format_social') inputChars += 6_000
    // A plugged-in Memory adds recalled notes (and a fixed note) to the prompt; reserve room for them.
    if (nodeData.memoryRecall && normalizedType === 'ai_agent') inputChars += MEMORY_RECALL_BUDGET_CHARS
    inputChars += (toolCount + (toolCount > 0 && nodeData.allowDelegation === true ? 1 : 0)) * TOOL_BUDGET_CHARS_EACH
  } catch {
    inputChars = 327_680 * 3
  }
  const estimatedInputTokens = Math.max(1, Math.ceil(inputChars / 3))
  return { estimatedInputTokens, maxOutputTokens: Math.min(327_680, rounds * maxOutputPerRound), maxOutputTokensPerCall: maxOutputPerRound, rounds }
}

/** Estimate a conservative reservation for AI nodes running inside a workflow. */
export function estimateWorkflowAiNodeBudget(nodeType: string, nodeData: Record<string, unknown>, context: Record<string, unknown>): number {
  // A step with a pinned decision (data.deterministicOutput, set by applying a
  // repeating-decision proposal) makes no provider call at all — its engine
  // path skips the reservation, so estimate zero rather than reserving
  // tokens for work that never happens.
  if (nodeData?.deterministicOutput && typeof nodeData.deterministicOutput === 'object') return 0
  const estimate = estimateWorkflowAiNodeTokenEstimate(nodeType, nodeData, context)
  if (!estimate) return 0
  const maxOutputPerRound = Math.ceil(estimate.maxOutputTokens / estimate.rounds)
  return Math.max(1, Math.min(327_680, estimate.rounds * (estimate.estimatedInputTokens + maxOutputPerRound)))
}

/** Use provider-reported usage when present; otherwise charge the full reservation. */
export function reportedWorkflowAiUsageTokens(output: Record<string, unknown>, reservedTokens: number): number {
  const usage = output.usage
  const maxBudgetTokens = 2_147_483_647n
  const boundedTotal = (value: bigint) => Number(value > maxBudgetTokens ? maxBudgetTokens : value)
  if (typeof usage === 'number' && Number.isSafeInteger(usage) && usage >= 0) return Math.min(2_147_483_647, usage)
  if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
    const record = usage as Record<string, unknown>
    if (record.usageReported === false) return reservedTokens
    const totalAliases = [record.total_tokens, record.totalTokens]
    const inputAliases = [record.prompt_tokens, record.promptTokens, record.input_tokens, record.inputTokens]
    const outputAliases = [record.completion_tokens, record.completionTokens, record.output_tokens, record.outputTokens]
    const embeddingAliases = [record.embeddingTokens, record.embedding_tokens]
    if (![totalAliases, inputAliases, outputAliases, embeddingAliases].every(values => suppliedIntegerAliasesAreConsistent(...values))) return reservedTokens
    const total = readNonNegativeInteger(...totalAliases)
    const hasEmbeddingModel = typeof record.embeddingModel === 'string' && record.embeddingModel.length > 0
    const embedding = readNonNegativeInteger(...embeddingAliases)
    const input = readNonNegativeInteger(...inputAliases)
    const outputTokens = readNonNegativeInteger(...outputAliases)
    // Provider total_tokens describes the input + output pair. A contradictory
    // total is not safe billing evidence: never choose the smaller counter.
    if (total !== null && input !== null && outputTokens !== null &&
      BigInt(total) !== BigInt(input) + BigInt(outputTokens)) return reservedTokens
    // If RAG's embedding provider omitted usage, keep the full reservation. Do
    // not silently undercharge based only on the completion response.
    if (hasEmbeddingModel && embedding === null) return reservedTokens
    if (total !== null) return boundedTotal(BigInt(total) + BigInt(embedding || 0))
    if (input !== null && outputTokens !== null) {
      return boundedTotal(BigInt(input) + BigInt(outputTokens) + BigInt(embedding || 0))
    }
  }
  return reservedTokens
}

export interface AiBudgetAttribution { operation: string; provider?: string; model?: string }

function safeAttribution(value: string | undefined, maxLength: number): string | null {
  if (!value) return null
  const safe = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLength)
  return safe || null
}

export async function reserveAiRunBudget(orgId: string, runId: string, requestedTokens: number, attribution: AiBudgetAttribution = { operation: 'ai_operation' }): Promise<AiBudgetReservationResult> {
  // Read the plan cap before reservation. The authoritative usage comparison happens inside the
  // same organization-row-locked SQL transaction as the daily reservation, preventing concurrent
  // requests from spending the same remaining monthly allowance.
  const monthly = await getAiMonthlyUsage(orgId)
  const operation = safeAttribution(attribution.operation, 80) || 'ai_operation'
  const provider = safeAttribution(attribution.provider, 80)
  const normalizedModel = attribution.provider ? normalizeAiModelId(attribution.provider, attribution.model) : attribution.model
  const model = safeAttribution(normalizedModel, 120)
  // Reservation and its attribution must commit together. A second write can
  // fail after the budget was charged, leaving an orphan reservation even
  // though no provider call was made.
  const { data, error } = await supabaseAdmin.rpc('reserve_ai_run_budget_with_attribution', {
    p_org_id: orgId,
    p_run_id: runId,
    p_requested_tokens: requestedTokens,
    p_operation: operation,
    p_monthly_limit: monthly.max,
    p_monthly_since: getAiMonthStart(),
    p_provider: provider,
    p_model: model,
  })
  if (error) {
    logger.error({ orgId, runId, error }, 'AI budget reservation and attribution failed')
    throw new Error('AI usage budget is unavailable; the run was blocked')
  }
  const row = Array.isArray(data) ? data[0] : data
  if (!row || typeof row.allowed !== 'boolean') throw new Error('AI usage budget returned an invalid result')
  const usedTokens = Number(row.used_tokens)
  const remainingTokens = Number(row.remaining_tokens)
  const reason = row.reason === 'monthly_plan' ? 'monthly_plan' : undefined
  const message = reason && monthly.max !== null
    ? aiMonthlyMessage({ ...monthly, used: usedTokens, remaining: remainingTokens })
    : undefined
  return {
    allowed: row.allowed,
    daily_limit: Number(row.daily_limit),
    used_tokens: usedTokens,
    remaining_tokens: remainingTokens,
    ...(reason ? { reason, message } : {}),
  }
}

/** Today's remaining AI tokens for an organization, without reserving anything. */
export async function peekAiBudgetRemaining(orgId: string): Promise<{ dailyLimit: number; usedTokens: number; remainingTokens: number }> {
  const { data, error } = await supabaseAdmin.rpc('get_ai_budget_usage', { p_org_id: orgId })
  if (error) {
    logger.error({ orgId, error }, 'AI budget check failed')
    throw new Error('AI usage budget is unavailable; the run was blocked')
  }
  const row = Array.isArray(data) ? data[0] : data
  const dailyLimit = Number(row?.daily_token_limit), usedTokens = Number(row?.used_tokens), remainingTokens = Number(row?.remaining_tokens)
  if (![dailyLimit, usedTokens, remainingTokens].every(Number.isFinite)) throw new Error('AI usage budget returned an invalid result')
  return { dailyLimit, usedTokens, remainingTokens }
}

export interface AiUsageDetails {
  inputTokens?: number | null
  outputTokens?: number | null
  embeddingTokens?: number | null
  cacheReadInputTokens?: number | null
  cacheWrite5mInputTokens?: number | null
  cacheWrite1hInputTokens?: number | null
  cacheWrite30mInputTokens?: number | null
  cacheWrite12hInputTokens?: number | null
  embeddingModel?: string | null
  usageReported?: boolean
  providerRequestIds?: string[]
  pricingRegion?: string | null
  pricingTier?: string | null
  pricingRateType?: string | null
  allowServerPricingScopeFallback?: boolean
}

function readNonNegativeInteger(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
    if (typeof value === 'string' && value.trim() && /^\d+$/.test(value.trim())) {
      const parsed = Number(value)
      if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed
    }
  }
  return null
}

/** Provider SDKs sometimes expose the same counter under multiple aliases.
 * Conflicting or malformed aliases are ambiguous billing evidence, not a
 * reason to silently trust whichever field happens to be listed first.
 */
function suppliedIntegerAliasesAreConsistent(...values: unknown[]): boolean {
  const supplied = values.filter(value => value !== undefined && value !== null)
  const parsed = supplied.map(value => readNonNegativeInteger(value))
  return parsed.every(value => value !== null) && new Set(parsed).size <= 1
}

/**
 * Resolve pricing dimensions from provider response metadata and trusted
 * server-side deployment configuration. Environment values never come from
 * workflow node data or API request bodies. A disagreement is a hard pricing
 * attribution conflict: keep token usage, but do not price it with either scope.
 */
function resolveTrustedPricingDimension(provider: string | null, dimension: 'REGION' | 'TIER' | 'RATE_TYPE', reported: string | null | undefined, allowServerFallback = true): { value: string | null; conflict: boolean } {
  if (reported === undefined) return { value: null, conflict: true }
  const key = provider && ['openai', 'anthropic', 'gemini'].includes(provider)
    ? `LAYLAFLOW_AI_${provider.toUpperCase()}_PRICING_${dimension}`
    : null
  const configured = allowServerFallback && key ? process.env[key] : undefined
  const trusted = configured === undefined || configured.trim() === ''
    ? null
    : configured.trim().length <= 80 && !/[\u0000-\u001f\u007f]/.test(configured)
      ? configured.trim()
      : undefined
  if (trusted === undefined) return { value: null, conflict: true }
  if (reported !== null && trusted !== null && reported !== trusted) return { value: null, conflict: true }
  return { value: reported ?? trusted, conflict: false }
}

/** Extract provider-reported usage from executor output without guessing token splits. */
export function extractAiUsageDetails(output: Record<string, unknown>): AiUsageDetails {
  const raw = output.usage
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const usage = raw as Record<string, unknown>
  const promptDetails = usage.prompt_tokens_details && typeof usage.prompt_tokens_details === 'object' && !Array.isArray(usage.prompt_tokens_details)
    ? usage.prompt_tokens_details as Record<string, unknown> : {}
  const cacheCreation = usage.cache_creation && typeof usage.cache_creation === 'object' && !Array.isArray(usage.cache_creation)
    ? usage.cache_creation as Record<string, unknown> : {}
  const suppliedCounterValuesValid = (...values: unknown[]) => {
    const supplied = values.filter(value => value !== undefined && value !== null).map(value => readNonNegativeInteger(value))
    return supplied.every(value => value !== null) && new Set(supplied).size <= 1
  }
  const cacheReadValues = [usage.cacheReadInputTokens, usage.cache_read_input_tokens, promptDetails.cached_tokens]
  const cacheWrite5mValues = [usage.cacheWrite5mInputTokens, cacheCreation.ephemeral_5m_input_tokens]
  const cacheWrite1hValues = [usage.cacheWrite1hInputTokens, cacheCreation.ephemeral_1h_input_tokens]
  const cacheWrite30mValues = [usage.cacheWrite30mInputTokens, usage.cache_write_30m_input_tokens]
  const cacheWrite12hValues = [usage.cacheWrite12hInputTokens, usage.cache_write_12h_input_tokens]
  const cacheReadInputTokens = readNonNegativeInteger(...cacheReadValues)
  const cacheWrite5mInputTokens = readNonNegativeInteger(...cacheWrite5mValues)
  const cacheWrite1hInputTokens = readNonNegativeInteger(...cacheWrite1hValues)
  const cacheWrite30mInputTokens = readNonNegativeInteger(...cacheWrite30mValues)
  const cacheWrite12hInputTokens = readNonNegativeInteger(...cacheWrite12hValues)
  const cacheWriteAggregate = readNonNegativeInteger(usage.cache_creation_input_tokens)
  // A supplied-but-malformed cache counter must never be silently normalized
  // to zero: doing so would understate actual billed usage.
  const suppliedCountersValid =
    suppliedCounterValuesValid(...cacheReadValues) &&
    suppliedCounterValuesValid(...cacheWrite5mValues) &&
    suppliedCounterValuesValid(...cacheWrite1hValues) &&
    suppliedCounterValuesValid(...cacheWrite30mValues) &&
    suppliedCounterValuesValid(...cacheWrite12hValues) &&
    (usage.cache_creation_input_tokens === undefined || usage.cache_creation_input_tokens === null || cacheWriteAggregate !== null)
  // Anthropic's aggregate cache-write count is insufficient to price safely if
  // the provider omits either lifetime counter or reports an inconsistent sum.
  const cacheLifetimeBreakdownComplete = cacheWriteAggregate === null ||
    (cacheWrite5mInputTokens !== null && cacheWrite1hInputTokens !== null &&
      BigInt(cacheWrite5mInputTokens) + BigInt(cacheWrite1hInputTokens) === BigInt(cacheWriteAggregate))
  const totalTokenValues = [usage.total_tokens, usage.totalTokens]
  const totalTokens = readNonNegativeInteger(...totalTokenValues)
  const inputTokenValues = [usage.promptTokens, usage.prompt_tokens, usage.inputTokens, usage.input_tokens]
  const outputTokenValues = [usage.completionTokens, usage.completion_tokens, usage.outputTokens, usage.output_tokens]
  const inputTokens = readNonNegativeInteger(...inputTokenValues)
  const outputTokens = readNonNegativeInteger(...outputTokenValues)
  const tokenAliasesValid =
    suppliedCounterValuesValid(...totalTokenValues) &&
    suppliedCounterValuesValid(...inputTokenValues) &&
    suppliedCounterValuesValid(...outputTokenValues) &&
    suppliedCounterValuesValid(usage.embeddingTokens, usage.embedding_tokens)
  const totalMatchesSplit = totalTokens === null || inputTokens === null || outputTokens === null ||
    BigInt(totalTokens) === BigInt(inputTokens) + BigInt(outputTokens)
  const tokenMetadataValid = tokenAliasesValid && totalMatchesSplit
  const cacheMetadataValid = suppliedCountersValid && cacheLifetimeBreakdownComplete
  const readPricingDimension = (...values: unknown[]): string | null | undefined => {
    const supplied = values.filter(value => value !== undefined && value !== null && value !== '')
    if (!supplied.length) return null
    const normalized = supplied.map(value =>
      typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 80 && !/[\u0000-\u001f\u007f]/.test(value)
        ? value.trim()
        : undefined,
    )
    if (normalized.some(value => value === undefined) || new Set(normalized).size > 1) return undefined
    return normalized[0] ?? null
  }
  const provider = typeof output.provider === 'string' ? output.provider.trim().toLowerCase() : null
  const reportedRegion = readPricingDimension(usage.pricingRegion, usage.inference_geo, usage.trustedPricingRegion, output.pricingRegion, output.inference_geo, output.trustedPricingRegion)
  const reportedTier = readPricingDimension(usage.pricingTier, usage.service_tier, usage.trustedPricingTier, output.pricingTier, output.service_tier, output.serviceTier, output.tier, output.trustedPricingTier)
  const reportedRateType = readPricingDimension(usage.pricingRateType, usage.rate_type, usage.trustedPricingRateType, output.pricingRateType, output.rate_type, output.trustedPricingRateType)
  const region = resolveTrustedPricingDimension(provider, 'REGION', reportedRegion, usage.allowServerPricingScopeFallback !== false && output.allowServerPricingScopeFallback !== false)
  const tier = resolveTrustedPricingDimension(provider, 'TIER', reportedTier, usage.allowServerPricingScopeFallback !== false && output.allowServerPricingScopeFallback !== false)
  const rateType = resolveTrustedPricingDimension(provider, 'RATE_TYPE', reportedRateType, usage.allowServerPricingScopeFallback !== false && output.allowServerPricingScopeFallback !== false)
  const pricingRegion = region.value
  const pricingTier = tier.value
  const pricingRateType = rateType.value
  const pricingDimensionsValid = !region.conflict && !tier.conflict && !rateType.conflict
  return {
    inputTokens: tokenMetadataValid ? inputTokens : null,
    outputTokens: tokenMetadataValid ? outputTokens : null,
    embeddingTokens: tokenMetadataValid ? readNonNegativeInteger(usage.embeddingTokens, usage.embedding_tokens) : null,
    cacheReadInputTokens,
    cacheWrite5mInputTokens,
    cacheWrite1hInputTokens,
    cacheWrite30mInputTokens,
    cacheWrite12hInputTokens,
    embeddingModel: typeof usage.embeddingModel === 'string' ? usage.embeddingModel : undefined,
    usageReported: usage.usageReported === false || !cacheMetadataValid || !tokenMetadataValid || !pricingDimensionsValid ? false : usage.usageReported as boolean | undefined,
    pricingRegion, pricingTier, pricingRateType,
    providerRequestIds: Array.isArray(usage.providerRequestIds) ? [...new Set(usage.providerRequestIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id)))].slice(0, 100) : [],
  }
}

function pendingAiUsageSnapshot(usage: AiUsageDetails): Record<string, unknown> {
  const boundedDimension = (value: string | null | undefined) =>
    value ? safeAttribution(value, 80) : null
  const embeddingModel = usage.embeddingModel ? safeAttribution(usage.embeddingModel, 120) : null
  const providerRequestIds = [...new Set((usage.providerRequestIds || []).filter((id): id is string =>
    typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id),
  ))].slice(0, 100)
  return {
    inputTokens: readNonNegativeInteger(usage.inputTokens),
    outputTokens: readNonNegativeInteger(usage.outputTokens),
    embeddingTokens: readNonNegativeInteger(usage.embeddingTokens),
    cacheReadInputTokens: readNonNegativeInteger(usage.cacheReadInputTokens),
    cacheWrite5mInputTokens: readNonNegativeInteger(usage.cacheWrite5mInputTokens),
    cacheWrite1hInputTokens: readNonNegativeInteger(usage.cacheWrite1hInputTokens),
    cacheWrite30mInputTokens: readNonNegativeInteger(usage.cacheWrite30mInputTokens),
    cacheWrite12hInputTokens: readNonNegativeInteger(usage.cacheWrite12hInputTokens),
    embeddingModel,
    usageReported: usage.usageReported === true,
    providerRequestIds,
    pricingRegion: boundedDimension(usage.pricingRegion),
    pricingTier: boundedDimension(usage.pricingTier),
    pricingRateType: boundedDimension(usage.pricingRateType),
    allowServerPricingScopeFallback: usage.allowServerPricingScopeFallback !== false,
  }
}

/**
 * Finalize token usage and a versioned USD cost estimate atomically. Cost is
 * persisted only when both input/output usage and an exact catalog price exist.
 */
export async function finalizeAiRunBudget(
  orgId: string,
  runId: string,
  actualTokens: number,
  status: 'completed' | 'failed',
  usage: AiUsageDetails = {},
) {
  let inputTokens: number | null = null
  let outputTokens: number | null = null
  let embeddingTokens: number | null = null
  let cacheReadInputTokens: number | null = null
  let cacheWrite5mInputTokens: number | null = null
  let cacheWrite1hInputTokens: number | null = null
  let cacheWrite30mInputTokens: number | null = null
  let cacheWrite12hInputTokens: number | null = null
  let embeddingModel: string | null = null
  let costMicrousd: number | null = null
  let costStatus: 'priced' | 'unpriced_model' | 'usage_incomplete' = 'usage_incomplete'
  let estimatePricingVersion: string | null = null

  let tokensToFinalize = Math.max(0, Math.min(2_147_483_647, Math.trunc(actualTokens)))
  const sanitizedUsage = pendingAiUsageSnapshot(usage)

  // Persist sanitized usage evidence before any follow-up reservation read. If
  // the attribution read, pricing lookup or final settlement later fails, the
  // worker still has enough information to retry safely.
  const { data: pendingSettlementRecorded, error: pendingSettlementError } = await supabaseAdmin.rpc('record_ai_run_pending_settlement', {
    p_org_id: orgId,
    p_run_id: runId,
    p_status: status,
    p_actual_tokens: tokensToFinalize,
    p_usage: sanitizedUsage,
  })
  if (pendingSettlementError || pendingSettlementRecorded !== true) {
    logger.error({ orgId, runId, error: pendingSettlementError, data: pendingSettlementRecorded }, 'AI usage settlement evidence could not be persisted')
    throw new Error('AI usage settlement evidence is unavailable; the reservation remains retained')
  }

  const { data: attribution, error: attributionReadError } = await supabaseAdmin
    .from('ai_budget_reservations').select('provider,model,reserved_tokens,created_at')
    .eq('org_id', orgId).eq('run_id', runId).maybeSingle()
  if (attributionReadError || !attribution) {
    logger.error({ orgId, runId, error: attributionReadError }, 'AI cost attribution lookup failed after usage snapshot persistence')
    throw new Error('AI usage cost attribution is temporarily unavailable; the pending settlement remains recoverable')
  }

  const provider = typeof attribution.provider === 'string' ? attribution.provider.trim().toLowerCase() : null
  const region = resolveTrustedPricingDimension(provider, 'REGION', usage.pricingRegion ?? null, usage.allowServerPricingScopeFallback !== false)
  const tier = resolveTrustedPricingDimension(provider, 'TIER', usage.pricingTier ?? null, usage.allowServerPricingScopeFallback !== false)
  const rateType = resolveTrustedPricingDimension(provider, 'RATE_TYPE', usage.pricingRateType ?? null, usage.allowServerPricingScopeFallback !== false)
  const pricingScopeConflict = region.conflict || tier.conflict || rateType.conflict
  const pricingRegion = region.value
  const pricingTier = tier.value
  const pricingRateType = rateType.value

  if (status === 'completed' && usage.usageReported !== true) {
    // The database snapshot RPC independently retains the full reserved amount
    // when usage is absent. Mirror it for the final cost-settlement call.
    tokensToFinalize = Number(attribution.reserved_tokens)
  }

  if (status === 'completed') {
    // Only explicitly complete provider usage may produce a token-derived
    // cost estimate. Missing/ambiguous usage keeps the full reservation and
    // every billable dimension NULL so no partial estimate is fabricated.
    const usageIsComplete = usage.usageReported === true
    inputTokens = usageIsComplete ? readNonNegativeInteger(usage.inputTokens) : null
    outputTokens = usageIsComplete ? readNonNegativeInteger(usage.outputTokens) : null
    embeddingTokens = usageIsComplete ? readNonNegativeInteger(usage.embeddingTokens) : null
    cacheReadInputTokens = usageIsComplete ? readNonNegativeInteger(usage.cacheReadInputTokens) : null
    cacheWrite5mInputTokens = usageIsComplete ? readNonNegativeInteger(usage.cacheWrite5mInputTokens) : null
    cacheWrite1hInputTokens = usageIsComplete ? readNonNegativeInteger(usage.cacheWrite1hInputTokens) : null
    cacheWrite30mInputTokens = usageIsComplete ? readNonNegativeInteger(usage.cacheWrite30mInputTokens) : null
    cacheWrite12hInputTokens = usageIsComplete ? readNonNegativeInteger(usage.cacheWrite12hInputTokens) : null
    embeddingModel = usageIsComplete ? usage.embeddingModel || null : null
    const model = typeof attribution.model === 'string' ? attribution.model : null
    let pricingProfile: AiPricingProfile | null = null
    let scopedRateMissing = pricingScopeConflict
    const requiresScopedPricingProfile = Boolean(
      pricingScopeConflict || pricingRegion ||
      (pricingTier && !['standard','default'].includes(pricingTier.toLowerCase())) ||
      (pricingRateType && !['standard','default'].includes(pricingRateType.toLowerCase()))
    )
    if (provider && model && ['openai','anthropic','gemini'].includes(provider)) {
      const { data: profileRows, error: profileError } = await supabaseAdmin.rpc('get_ai_pricing_profile', {
        p_org_id: orgId,
        p_provider: provider,
        p_model: model,
        p_region: pricingRegion ?? null,
        p_tier: pricingTier ?? null,
        p_rate_type: pricingRateType ?? null,
        p_at: attribution.created_at,
      })
      if (profileError) {
        logger.error({ orgId, runId, error: profileError }, 'Organization pricing profile lookup failed')
        throw new Error('Organization AI pricing is unavailable; cost finalization was blocked')
      }
      const profile = Array.isArray(profileRows) ? profileRows[0] : profileRows
      if (profile?.scope_required === true) scopedRateMissing = true
      else if (profile?.profile_id) pricingProfile = {
        id: String(profile.profile_id),
        version: String(profile.profile_version),
        rates: profile.rates as AiPricingProfile['rates'],
      }
      else if (requiresScopedPricingProfile) {
        // Do not silently use standard pricing when a region/tier-specific rate was requested.
        scopedRateMissing = true
      }
    }
    let embeddingPricingProfile: AiPricingProfile | null = null
    if (embeddingModel && Number(embeddingTokens) > 0) {
      const { data: embeddingProfileRows, error: embeddingProfileError } = await supabaseAdmin.rpc('get_ai_pricing_profile', {
        p_org_id: orgId,
        p_provider: 'openai',
        p_model: embeddingModel,
        p_region: pricingRegion ?? null,
        p_tier: pricingTier ?? null,
        p_rate_type: pricingRateType ?? null,
        p_at: attribution.created_at,
      })
      if (embeddingProfileError) {
        logger.error({ orgId, runId, error: embeddingProfileError }, 'Embedding pricing profile lookup failed')
        throw new Error('Embedding pricing is unavailable; cost finalization was blocked')
      }
      const embeddingProfile = Array.isArray(embeddingProfileRows) ? embeddingProfileRows[0] : embeddingProfileRows
      if (embeddingProfile?.scope_required === true) scopedRateMissing = true
      else if (embeddingProfile?.profile_id) embeddingPricingProfile = {
        id: String(embeddingProfile.profile_id),
        version: String(embeddingProfile.profile_version),
        rates: embeddingProfile.rates as AiPricingProfile['rates'],
      }
      else if (requiresScopedPricingProfile) scopedRateMissing = true
    }
    const estimate = estimateAiCostMicrousd({
      provider, model,
      inputTokens,
      outputTokens,
      cacheReadInputTokens,
      cacheWrite5mInputTokens,
      cacheWrite1hInputTokens,
      cacheWrite30mInputTokens,
      cacheWrite12hInputTokens,
      embeddingModel,
      embeddingTokens,
      pricingProfile,
      embeddingPricingProfile,
    })
    if (scopedRateMissing) {
      costMicrousd = null
      costStatus = 'usage_incomplete'
      estimatePricingVersion = null
    } else {
      costMicrousd = estimate.costMicrousd
      costStatus = estimate.costStatus
      estimatePricingVersion = estimate.pricingVersion
    }
  }

  const requestIds = [...new Set((usage.providerRequestIds || []).filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id)))].slice(0, 100)
  if (requestIds.length) {
    const { error: requestIdError } = await supabaseAdmin.from('ai_budget_reservations').update({ provider_request_ids: requestIds }).eq('org_id', orgId).eq('run_id', runId)
    if (requestIdError) throw new Error('Could not persist provider request attribution')
  }
  const { data, error } = await supabaseAdmin.rpc('finalize_ai_run_cost_v3', {
    p_org_id: orgId,
    p_run_id: runId,
    p_actual_tokens: tokensToFinalize,
    p_status: status,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
    p_cache_read_input_tokens: cacheReadInputTokens,
    p_cache_write_5m_input_tokens: cacheWrite5mInputTokens,
    p_cache_write_1h_input_tokens: cacheWrite1hInputTokens,
    p_cache_write_30m_input_tokens: cacheWrite30mInputTokens,
    p_cache_write_12h_input_tokens: cacheWrite12hInputTokens,
    p_embedding_tokens: embeddingTokens,
    p_embedding_model: embeddingModel,
    p_estimated_cost_microusd: costMicrousd,
    p_pricing_catalog_version: status === 'completed' ? estimatePricingVersion : null,
    p_cost_status: costStatus,
  })
  if (error) {
    logger.error({ orgId, runId, error, data }, 'AI budget and cost finalization failed')
    throw new Error('Could not finalize AI usage and cost accounting')
  }
  if (data !== true) {
    // Multiple worker instances may reconcile the same durable checkpoint.
    // The SQL update is fenced by status='reserved'; a loser may observe false
    // after the winner has committed the exact same settlement.
    const { data: existing, error: existingError } = await supabaseAdmin
      .from('ai_budget_reservations')
      .select('status,actual_tokens')
      .eq('org_id', orgId)
      .eq('run_id', runId)
      .maybeSingle()
    const alreadySettled = !existingError && existing?.status === status
      && (status !== 'completed' || Number(existing.actual_tokens) === tokensToFinalize)
    if (!alreadySettled) {
      logger.error({ orgId, runId, error, data, existingError, existingStatus: existing?.status }, 'AI budget and cost finalization failed')
      throw new Error('Could not finalize AI usage and cost accounting')
    }
  }
}

/**
 * Marks a reservation whose provider request received no response. This is
 * deliberately separate from settlement: the worker must not release it
 * until an operator checks the provider's usage/billing evidence.
 */
export async function markAiRunProviderOutcomeUnknown(orgId: string, runId: string): Promise<void> {
  const { data, error } = await supabaseAdmin.from('ai_budget_reservations')
    .update({ provider_outcome: 'unknown', provider_outcome_unknown_at: new Date().toISOString() })
    .eq('org_id', orgId).eq('run_id', runId).eq('status', 'reserved')
    .select('run_id').maybeSingle()
  if (error || !data?.run_id) {
    logger.error({ orgId, runId, error }, 'Could not mark provider outcome as unknown; reservation remains retained')
    throw new Error('Could not record the unknown provider outcome')
  }
}

export interface AiBudgetReconciliationSummary {
  scanned: number
  reconciled: number
  awaitingCheckpoint: number
  invalidIdentity: number
  failed: number
}

/**
 * Retry durable AI settlements across all governed AI entry points. Newer
 * reservations carry a sanitized pending usage snapshot written by
 * finalizeAiRunBudget before pricing/finalization. Older workflow reservations
 * are recovered from their successful node checkpoint. Unknown outcomes
 * without either source remain reserved.
 */
export async function reconcilePendingAiBudgetSettlements(options: {
  limit?: number
  graceMs?: number
  orgId?: string
} = {}): Promise<AiBudgetReconciliationSummary> {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
  const graceMs = Math.max(30_000, Math.min(24 * 60 * 60_000, Math.trunc(options.graceMs ?? 60_000)))
  const olderThan = new Date(Date.now() - graceMs).toISOString()
  const summary: AiBudgetReconciliationSummary = {
    scanned: 0,
    reconciled: 0,
    awaitingCheckpoint: 0,
    invalidIdentity: 0,
    failed: 0,
  }

  let pendingQuery = supabaseAdmin
    .from('ai_budget_reservations')
    .select('run_id,org_id,pending_status,pending_actual_tokens,pending_usage,pending_settlement_at,reconciliation_checked_at')
    .eq('status', 'reserved')
    .not('pending_status', 'is', null)
    .lt('pending_settlement_at', olderThan)
    .lt('reconciliation_checked_at', olderThan)
  if (options.orgId) pendingQuery = pendingQuery.eq('org_id', options.orgId)
  const { data: pendingSettlements, error: pendingScanError } = await pendingQuery
    .order('reconciliation_checked_at', { ascending: true })
    .limit(limit)

  if (pendingScanError) {
    logger.error({ error: pendingScanError }, 'Pending AI settlement snapshot scan failed')
    throw new Error('Pending AI budget reconciliation is temporarily unavailable')
  }

  const markReconciliationAttempt = async (orgId: string, runId: string, expectedCheckedAt: string): Promise<boolean> => {
    // Compare-and-set the scan timestamp. Multiple worker processes can read
    // the same overdue candidate, but only the first update with this prior
    // timestamp may claim it. A competing worker receives no row and skips it.
    if (!expectedCheckedAt) return false
    const { data, error } = await supabaseAdmin
      .from('ai_budget_reservations')
      .update({ reconciliation_checked_at: new Date().toISOString() })
      .eq('org_id', orgId)
      .eq('run_id', runId)
      .eq('status', 'reserved')
      .eq('reconciliation_checked_at', expectedCheckedAt)
      .lt('reconciliation_checked_at', olderThan)
      .select('run_id')
      .maybeSingle()
    if (error) throw error
    return Boolean(data?.run_id)
  }

  for (const pending of pendingSettlements || []) {
    summary.scanned += 1
    try {
      const stillReserved = await markReconciliationAttempt(String(pending.org_id), String(pending.run_id), String(pending.reconciliation_checked_at || ''))
      if (!stillReserved) continue
    } catch (error) {
      summary.failed += 1
      logger.warn({ runId: pending.run_id, orgId: pending.org_id, error }, 'Could not record pending AI settlement reconciliation attempt')
      continue
    }
    const pendingStatus = pending.pending_status === 'completed' || pending.pending_status === 'failed'
      ? pending.pending_status
      : null
    const pendingTokens = Number(pending.pending_actual_tokens)
    const pendingUsage = pending.pending_usage && typeof pending.pending_usage === 'object' && !Array.isArray(pending.pending_usage)
      ? pending.pending_usage as AiUsageDetails
      : null
    if (!pendingStatus || !Number.isSafeInteger(pendingTokens) || pendingTokens < 0 || !pendingUsage) {
      summary.invalidIdentity += 1
      logger.warn({ runId: pending.run_id, orgId: pending.org_id }, 'Skipping invalid pending AI settlement snapshot')
      continue
    }
    try {
      await finalizeAiRunBudget(String(pending.org_id), String(pending.run_id), pendingTokens, pendingStatus, pendingUsage)
      summary.reconciled += 1
      logger.info({ runId: pending.run_id, orgId: pending.org_id, status: pendingStatus }, 'Reconciled AI budget from durable pending usage snapshot')
    } catch (error) {
      summary.failed += 1
      logger.error({ runId: pending.run_id, orgId: pending.org_id, error }, 'AI budget settlement retry failed; reservation remains retained')
    }
  }

  // Backward compatibility for workflow AI reservations written before
  // pending-settlement snapshots existed. Only a durable success checkpoint
  // can establish a completed outcome; all other states remain reserved.
  let legacyWorkflowQuery = supabaseAdmin
    .from('ai_budget_reservations')
    .select('run_id,org_id,reserved_tokens,created_at,operation,reconciliation_checked_at')
    .eq('status', 'reserved')
    .like('operation', 'workflow_node:%')
    .is('pending_status', null)
    .lt('created_at', olderThan)
    .lt('reconciliation_checked_at', olderThan)
  if (options.orgId) legacyWorkflowQuery = legacyWorkflowQuery.eq('org_id', options.orgId)
  const { data: legacyReservations, error: legacyScanError } = await legacyWorkflowQuery
    .order('reconciliation_checked_at', { ascending: true })
    .limit(limit)

  if (legacyScanError) {
    logger.error({ error: legacyScanError }, 'Legacy workflow AI budget reconciliation scan failed')
    throw new Error('Pending AI budget reconciliation is temporarily unavailable')
  }

  for (const reservation of legacyReservations || []) {
    summary.scanned += 1
    const runId = typeof reservation.run_id === 'string' ? reservation.run_id : ''
    try {
      const stillReserved = await markReconciliationAttempt(String(reservation.org_id), runId, String(reservation.reconciliation_checked_at || ''))
      if (!stillReserved) continue
    } catch (error) {
      summary.failed += 1
      logger.warn({ runId, orgId: reservation.org_id, error }, 'Could not record legacy AI reconciliation attempt')
      continue
    }
    const separator = runId.indexOf(':')
    const executionId = separator > 0 ? runId.slice(0, separator) : ''
    const nodeExecutionId = separator > 0 ? runId.slice(separator + 1) : ''
    const reservedTokens = Number(reservation.reserved_tokens)
    if (!executionId.startsWith('exec-') || !nodeExecutionId.startsWith('ne-')
      || !Number.isSafeInteger(reservedTokens) || reservedTokens < 1) {
      summary.invalidIdentity += 1
      logger.warn({ runId, orgId: reservation.org_id }, 'Skipping legacy workflow AI reservation with an invalid reconciliation identity')
      continue
    }

    const { data: checkpoint, error: checkpointError } = await supabaseAdmin
      .from(TABLES.node_executions)
      .select('id,status,output')
      .eq('id', nodeExecutionId)
      .eq('execution_id', executionId)
      .maybeSingle()

    if (checkpointError) {
      summary.failed += 1
      logger.warn({ runId, executionId, nodeExecutionId, error: checkpointError }, 'Could not read workflow AI success checkpoint for budget reconciliation')
      continue
    }
    if (!checkpoint || checkpoint.status !== 'success') {
      summary.awaitingCheckpoint += 1
      continue
    }

    const output = checkpoint.output && typeof checkpoint.output === 'object' && !Array.isArray(checkpoint.output)
      ? checkpoint.output as Record<string, unknown>
      : {}
    try {
      const actualTokens = reportedWorkflowAiUsageTokens(output, reservedTokens)
      await finalizeAiRunBudget(
        String(reservation.org_id),
        runId,
        actualTokens,
        'completed',
        extractAiUsageDetails(output),
      )
      summary.reconciled += 1
      logger.info({ runId, orgId: reservation.org_id, actualTokens }, 'Reconciled legacy workflow AI budget from durable success checkpoint')
    } catch (error) {
      summary.failed += 1
      logger.error({ runId, orgId: reservation.org_id, error }, 'Legacy workflow AI budget settlement retry failed; reservation remains retained')
    }
  }

  return summary
}

