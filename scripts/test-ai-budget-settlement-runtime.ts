import { supabaseAdmin } from '@/lib/db'
import { finalizeAiRunBudget, reserveAiRunBudget } from '@/services/ai-budget'

const orgIdFromEnv = process.env.E2E_TEST_ORG_ID
if (!orgIdFromEnv) throw new Error('E2E_TEST_ORG_ID is required for local pricing settlement verification')
const orgId: string = orgIdFromEnv

const suffix = Date.now().toString()
const profileIdFromEnv = process.env.E2E_TEST_PRICING_PROFILE_ID
if (!profileIdFromEnv) throw new Error('E2E_TEST_PRICING_PROFILE_ID is required for local pricing settlement verification')
const profileId: string = profileIdFromEnv

async function reserve(runId: string) {
  const result = await reserveAiRunBudget(orgId, runId, 1000, {
    operation: 'phase1_pricing_profile_runtime',
    provider: 'openai',
    model: 'gpt-4o-mini',
  })
  if (!result.allowed) throw new Error('Local organization AI budget unexpectedly denied the pricing-profile test reservation')
}

const pricedRunId = 'phase1-profile-priced-' + suffix
await reserve(pricedRunId)
await finalizeAiRunBudget(orgId, pricedRunId, 100, 'completed', {
  inputTokens: 80,
  outputTokens: 20,
  usageReported: true,
  providerRequestIds: ['phase1-profile-priced-request-' + suffix],
  pricingRegion: 'us-east-1',
  pricingTier: 'batch',
  pricingRateType: 'negotiated',
  allowServerPricingScopeFallback: false,
})

const missingScopeRunId = 'phase1-profile-missing-scope-' + suffix
await reserve(missingScopeRunId)
await finalizeAiRunBudget(orgId, missingScopeRunId, 100, 'completed', {
  inputTokens: 80,
  outputTokens: 20,
  usageReported: true,
  providerRequestIds: ['phase1-profile-missing-scope-request-' + suffix],
  allowServerPricingScopeFallback: false,
})

const { data, error } = await supabaseAdmin.from('ai_budget_reservations')
  .select('run_id,status,actual_tokens,estimated_cost_microusd,pricing_catalog_version,cost_status,provider,model')
  .eq('org_id', orgId)
  .in('run_id', [pricedRunId, missingScopeRunId])
if (error || !Array.isArray(data) || data.length !== 2) {
  throw new Error('Could not read both durable pricing settlement results: ' + (error?.message || 'missing rows'))
}
const priced = data.find(row => row.run_id === pricedRunId)
const missing = data.find(row => row.run_id === missingScopeRunId)

if (!priced || priced.status !== 'completed' || priced.cost_status !== 'priced'
  || Number(priced.actual_tokens) !== 100 || Number(priced.estimated_cost_microusd) !== 120
  || priced.provider !== 'openai' || priced.model !== 'gpt-4o-mini'
  || typeof priced.pricing_catalog_version !== 'string' || !priced.pricing_catalog_version.includes(profileId + '@v1')) {
  throw new Error('Budget settlement did not persist the exact negotiated profile version and calculated cost')
}
if (!missing || missing.status !== 'completed' || missing.cost_status !== 'usage_incomplete'
  || missing.estimated_cost_microusd !== null || missing.pricing_catalog_version !== null) {
  throw new Error('Budget settlement did not fail closed when the active scoped pricing profile had no trusted scope')
}

console.log('Runtime budget settlement passed: exact organization profile selected and version persisted; missing trusted scope retained usage without inventing a cost.')
