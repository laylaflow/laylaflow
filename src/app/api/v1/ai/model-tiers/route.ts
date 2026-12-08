import { createHandlers, ok, badRequest, serverError, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import { readBoundedRequestJson } from '@/services/http-utils'
import { listPricedChatModels } from '@/services/ai-pricing'
import { AiTiersUnavailableError, deleteTierMapping, loadTierMapping, saveTierMapping } from '@/services/ai-tier-settings'
import { AI_TIERS, AI_TIER_LABELS, AI_TIER_PROVIDERS, SUGGESTED_TIER_MAPPING, parseTierMapping } from '@/services/ai-tiers'

// Organization model tiers: which model Fast, Balanced and Reasoning mean for each
// provider. Any member can read them (the step editor shows what a tier means);
// only owners and admins can change them. Session-only: not mapped to any API token scope.
export const { GET, PUT, DELETE } = createHandlers({
  async GET(_req, ctx) {
    try {
      const mapping = await loadTierMapping(ctx.orgId)
      const models = listPricedChatModels()
        .filter(model => (AI_TIER_PROVIDERS as readonly string[]).includes(model.provider))
        .map(model => ({ provider: model.provider, model: model.model, inputUsdPerMillion: model.inputUsdPerMillion, outputUsdPerMillion: model.outputUsdPerMillion }))
      return ok({ mapping, suggested: SUGGESTED_TIER_MAPPING, tiers: AI_TIERS.map(id => ({ id, ...AI_TIER_LABELS[id] })), providers: AI_TIER_PROVIDERS, models })
    } catch (error) {
      if (error instanceof AiTiersUnavailableError) return serviceUnavailable('AI model tiers are temporarily unavailable')
      return serverError('Failed to load AI model tiers')
    }
  },

  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 8 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = parseTierMapping((body as { mapping?: unknown } | null)?.mapping)
    if (!parsed.ok) return badRequest(parsed.error)
    try { await saveTierMapping(ctx.orgId, ctx.userId, parsed.mapping) }
    catch { return serverError('Failed to save AI model tiers') }
    return ok({ mapping: parsed.mapping })
  },

  async DELETE(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    try { await deleteTierMapping(ctx.orgId) }
    catch { return serverError('Failed to remove AI model tiers') }
    return ok({ mapping: null })
  },
})
