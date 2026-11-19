import { z } from 'zod'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { estimateAiCostMicrousd, listPricedChatModels } from './ai-pricing'
import { parsePolicyModelEntry, ROUTING_PROVIDERS, type AiModelPolicy } from './ai-routing'
import { getAiEmbeddingMetadata, getAiModelMetadata, KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS } from './ai-model-catalog'

function embeddingModelPriced(model: string): boolean {
  const metadata = getAiEmbeddingMetadata('openai', model)
  return metadata?.knowledgeBaseCompatible === true
    && metadata.dimensions === KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS
    && estimateAiCostMicrousd({ provider: 'openai', model, inputTokens: 1000, outputTokens: 0 }).costMicrousd !== null
}

export class AiModelPolicyUnavailableError extends Error {
  constructor() {
    super('AI model policy is unavailable')
    this.name = 'AiModelPolicyUnavailableError'
  }
}

export const AI_MODEL_POLICY_COLUMNS = 'allowed_models,fallback_enabled,fallback_models,max_cost_per_request_microusd,allowed_embedding_models,updated_at'

function toPolicy(row: Record<string, unknown>): AiModelPolicy {
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
  const cost = row.max_cost_per_request_microusd
  return {
    allowedModels: row.allowed_models == null ? null : list(row.allowed_models),
    fallbackEnabled: row.fallback_enabled === true,
    fallbackModels: list(row.fallback_models),
    // bigint may arrive as a string
    maxCostPerRequestMicrousd: cost == null ? null : Number(cost),
    allowedEmbeddingModels: row.allowed_embedding_models == null ? null : list(row.allowed_embedding_models),
  }
}

/**
 * Load an organization's policy. Returns null when the org has none (legacy
 * behaviour). Fails CLOSED: if the policy cannot be read, the caller must not
 * run the model, because the policy might have forbidden it.
 */
export async function loadAiModelPolicy(orgId: string): Promise<AiModelPolicy | null> {
  const { data, error } = await supabaseAdmin.from(TABLES.ai_model_policies).select(AI_MODEL_POLICY_COLUMNS).eq('org_id', orgId).maybeSingle()
  if (error) {
    logger.error({ orgId, error }, 'AI model policy lookup failed')
    throw new AiModelPolicyUnavailableError()
  }
  return data ? toPolicy(data as Record<string, unknown>) : null
}

const modelEntry = z.string().trim().min(3).max(130)

export const AiModelPolicyInputSchema = z.object({
  allowedModels: z.array(modelEntry).max(50).nullable(),
  fallbackEnabled: z.boolean(),
  fallbackModels: z.array(modelEntry).max(10).default([]),
  maxCostPerRequestMicrousd: z.number().int().min(1).max(1_000_000_000_000).nullable().default(null),
  allowedEmbeddingModels: z.array(modelEntry).max(20).nullable().default(null),
}).strict()

export type AiModelPolicyInput = z.output<typeof AiModelPolicyInputSchema>

/** Normalize entries and enforce the rules that keep fallback safe. Returns an error message or the clean policy. */
export function normalizeAiModelPolicy(input: AiModelPolicyInput): { error: string } | { policy: AiModelPolicy } {
  const normalizeList = (entries: string[], label: string): string[] | { error: string } => {
    const out: string[] = []
    for (const entry of entries) {
      const parsed = parsePolicyModelEntry(entry)
      if (!parsed) return { error: `${label} entry "${entry.slice(0, 60)}" must look like provider:model (model routing only supports openai and anthropic)` }
      if (!ROUTING_PROVIDERS.has(parsed.provider)) return { error: `${label} entry "${entry.slice(0, 60)}" is not an OpenAI or Anthropic model; model routing only supports openai:<model> and anthropic:<model>` }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(parsed.model)) return { error: `${label} entry "${entry.slice(0, 60)}" contains invalid characters` }
      if (!out.includes(parsed.key)) out.push(parsed.key)
    }
    return out
  }
  const allowed = input.allowedModels === null ? null : normalizeList(input.allowedModels, 'Allowed model')
  if (allowed && !Array.isArray(allowed)) return allowed
  const fallback = normalizeList(input.fallbackModels, 'Fallback model')
  if (!Array.isArray(fallback)) return fallback

  if (!input.fallbackEnabled && fallback.length > 0) return { error: 'Fallback models were provided but fallback is not enabled' }
  if (input.fallbackEnabled && fallback.length === 0) return { error: 'Choose at least one fallback model or turn fallback off' }
  if (allowed) {
    const outside = fallback.find(key => !allowed.includes(key))
    if (outside) return { error: `Fallback model ${outside} must also be in the allowed list` }
  }
  const priced = new Set(listPricedChatModels().map(item => `${item.provider}:${item.model}`))
  const unpriced = fallback.find(key => !priced.has(key))
  if (unpriced) return { error: `Fallback model ${unpriced} has no known price; automatic fallback is only allowed to priced models` }
  const nonAgentFallback = fallback.find(key => {
    const parsed = parsePolicyModelEntry(key)
    return !parsed || !getAiModelMetadata(parsed.provider, parsed.model).flowPilotCapabilities.includes('tools')
  })
  if (nonAgentFallback) return { error: `Fallback model ${nonAgentFallback} cannot run agent tools through FlowPilot's current provider adapter` }

  let embeddings: string[] | null = null
  if (input.allowedEmbeddingModels !== null) {
    embeddings = []
    for (const entry of input.allowedEmbeddingModels) {
      const parsed = parsePolicyModelEntry(entry)
      if (!parsed || parsed.provider !== 'openai' || !parsed.model.startsWith('text-embedding-') || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(parsed.model)) {
        return { error: `Embedding model entry "${entry.slice(0, 60)}" must look like openai:text-embedding-<name>` }
      }
      if (!embeddingModelPriced(parsed.model)) return { error: `Embedding model ${parsed.key} is unpriced, unverified, or incompatible with FlowPilot's ${KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS}-dimension knowledge-base vectors` }
      if (!embeddings.includes(parsed.key)) embeddings.push(parsed.key)
    }
  }

  return { policy: { allowedModels: allowed as string[] | null, fallbackEnabled: input.fallbackEnabled, fallbackModels: fallback, maxCostPerRequestMicrousd: input.maxCostPerRequestMicrousd, allowedEmbeddingModels: embeddings } }
}

export async function saveAiModelPolicy(orgId: string, userId: string, policy: AiModelPolicy): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.ai_model_policies).upsert({
    org_id: orgId,
    allowed_models: policy.allowedModels,
    fallback_enabled: policy.fallbackEnabled,
    fallback_models: policy.fallbackModels,
    max_cost_per_request_microusd: policy.maxCostPerRequestMicrousd,
    allowed_embedding_models: policy.allowedEmbeddingModels ?? null,
    updated_by: userId,
  }, { onConflict: 'org_id' })
  if (error) {
    logger.error({ orgId, error }, 'AI model policy save failed')
    throw new Error('Failed to save AI model policy')
  }
}

export async function deleteAiModelPolicy(orgId: string): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.ai_model_policies).delete().eq('org_id', orgId)
  if (error) {
    logger.error({ orgId, error }, 'AI model policy delete failed')
    throw new Error('Failed to remove AI model policy')
  }
}
