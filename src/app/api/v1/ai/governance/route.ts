import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { AI_PRICING_CATALOG_VERSION } from '@/services/ai-pricing'

/** Row shape of the get_ai_budget_recent_usage RPC (migrations/0045_ai_budget_money_text_rpc.sql). */
interface AiBudgetRecentUsageRow {
  run_id: string
  status: string
  reserved_tokens: number
  actual_tokens: number | null
  created_at: string
  finalized_at: string | null
  operation: string
  provider: string | null
  model: string | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read_input_tokens: number | null
  cache_write_5m_input_tokens: number | null
  cache_write_1h_input_tokens: number | null
  embedding_tokens: number | null
  embedding_model: string | null
  estimated_cost_microusd: string | null
  pricing_catalog_version: string | null
  cost_status: string
}

export const { GET, PUT } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data: budget, error } = await supabaseAdmin.from('org_ai_budgets')
      .select('daily_token_limit,updated_at,updated_by').eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Could not load AI governance settings')
    const { data: summary, error: usageError } = await supabaseAdmin.rpc('get_ai_budget_usage', { p_org_id: ctx.orgId })
    if (usageError) return serverError('Could not load AI usage data')
    const row = Array.isArray(summary) ? summary[0] : summary
    if (!row) return serverError('AI usage summary is unavailable')
    const utcDayStart = new Date()
    utcDayStart.setUTCHours(0, 0, 0, 0)
    const { data: recentRows, error: historyError } = await supabaseAdmin.rpc('get_ai_budget_recent_usage', {
      p_org_id: ctx.orgId,
      p_since: utcDayStart.toISOString(),
    })
    if (historyError) return serverError('Could not load recent AI usage history')
    const recentUsage = (recentRows || []).map((item: AiBudgetRecentUsageRow) => ({
      status: item.status,
      operation: item.operation || 'ai_operation',
      provider: item.provider ?? null,
      model: item.model ?? null,
      reservedTokens: Number(item.reserved_tokens),
      actualTokens: item.actual_tokens === null ? null : Number(item.actual_tokens),
      inputTokens: item.input_tokens === null ? null : Number(item.input_tokens),
      outputTokens: item.output_tokens === null ? null : Number(item.output_tokens),
      cacheReadInputTokens: item.cache_read_input_tokens === null ? null : Number(item.cache_read_input_tokens),
      cacheWrite5mInputTokens: item.cache_write_5m_input_tokens === null ? null : Number(item.cache_write_5m_input_tokens),
      cacheWrite1hInputTokens: item.cache_write_1h_input_tokens === null ? null : Number(item.cache_write_1h_input_tokens),
      embeddingTokens: item.embedding_tokens === null ? null : Number(item.embedding_tokens),
      embeddingModel: item.embedding_model ?? null,
      estimatedCostMicrousd: item.estimated_cost_microusd === null ? null : String(item.estimated_cost_microusd),
      costStatus: item.cost_status || 'usage_incomplete',
      pricingCatalogVersion: item.pricing_catalog_version ?? null,
      createdAt: item.created_at,
      finalizedAt: item.finalized_at,
    }))
    return ok({ dailyTokenLimit: Number(row.daily_token_limit), usedTokens: Number(row.used_tokens), remainingTokens: Number(row.remaining_tokens), estimatedCostMicrousd: String(row.estimated_cost_microusd ?? '0'), pricedRuns: Number(row.priced_runs || 0), unpricedRuns: Number(row.unpriced_runs || 0), pricingCatalogVersion: AI_PRICING_CATALOG_VERSION, updatedAt: budget?.updated_at ?? null, recentUsage })
  },
  async PUT(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: Record<string, unknown>
    try { body = await req.json() as Record<string, unknown> } catch { return badRequest('Request body must be valid JSON') }
    const limit = body.dailyTokenLimit
    if (!Number.isInteger(limit) || Number(limit) < 1000 || Number(limit) > 1_000_000_000) {
      return badRequest('dailyTokenLimit must be an integer between 1,000 and 1,000,000,000')
    }
    const { data, error } = await supabaseAdmin.from('org_ai_budgets').upsert({
      org_id: ctx.orgId, daily_token_limit: limit, updated_by: ctx.userId, updated_at: new Date().toISOString(),
    }, { onConflict: 'org_id' }).select('daily_token_limit,updated_at').single()
    if (error || !data) return serverError('Could not update AI usage budget')
    return ok({ dailyTokenLimit: Number(data.daily_token_limit), updatedAt: data.updated_at })
  },
})
