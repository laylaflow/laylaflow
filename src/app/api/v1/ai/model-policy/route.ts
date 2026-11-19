import { createHandlers, ok, badRequest, serverError, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { validateInput } from '@/lib/validations'
import {
  AiModelPolicyInputSchema, AiModelPolicyUnavailableError, deleteAiModelPolicy, loadAiModelPolicy,
  normalizeAiModelPolicy, saveAiModelPolicy,
} from '@/services/ai-model-policy'
import { ROUTING_PROVIDERS } from '@/services/ai-routing'
import { AI_PRICING_CATALOG_VERSION, listPricedChatModels } from '@/services/ai-pricing'
import { AI_MODEL_CATALOG_VERSION, AI_MODEL_TASK_PROFILES, listAiEmbeddingModels } from '@/services/ai-model-catalog'

// Organization AI model policy: which models may run, which may be used as an
// automatic fallback, and a per-request cost ceiling. Any member can read it
// (so the UI can explain refusals); only owners and admins can change it.
// Session-only: not mapped to any API token scope.
export const { GET, PUT, DELETE } = createHandlers({
  async GET(_req, ctx) {
    try {
      const policy = await loadAiModelPolicy(ctx.orgId)
      return ok({
        policy,
        catalog: {
          version: AI_PRICING_CATALOG_VERSION,
          metadataVersion: AI_MODEL_CATALOG_VERSION,
          models: listPricedChatModels().filter(model => ROUTING_PROVIDERS.has(model.provider)),
          embeddingModels: listAiEmbeddingModels(),
          tasks: Object.values(AI_MODEL_TASK_PROFILES),
        },
      })
    } catch (error) {
      if (error instanceof AiModelPolicyUnavailableError) return serviceUnavailable('AI model policy is temporarily unavailable')
      return serverError('Failed to load AI model policy')
    }
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 32 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(AiModelPolicyInputSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const normalized = normalizeAiModelPolicy(parsed.data)
    if ('error' in normalized) return badRequest(normalized.error)
    try {
      await saveAiModelPolicy(ctx.orgId, ctx.userId, normalized.policy)
    } catch {
      return serverError('Failed to save AI model policy')
    }
    return ok({ policy: normalized.policy })
  },

  async DELETE(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    try { await deleteAiModelPolicy(ctx.orgId) }
    catch { return serverError('Failed to remove AI model policy') }
    return ok({ policy: null })
  },
})
