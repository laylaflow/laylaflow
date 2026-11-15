import { createHandlers, ok } from '@/lib/api-handler'
import { getOrgBillingState, countExecutionsThisMonth, PLAN_LIMITS } from '@/lib/plan-limits'

/**
 * GET /api/v1/billing/usage
 *
 * Returns the current org's billing state + usage for the month.
 * Used by the billing dashboard UI.
 *
 * Strictly additive: a new route. No existing route is modified.
 */

const handlers = createHandlers({
  async GET(_req, ctx) {
    const billingState = await getOrgBillingState(ctx.orgId)
    const executionsThisMonth = await countExecutionsThisMonth(ctx.orgId)
    const limit = PLAN_LIMITS[billingState.plan]

    return ok({
      plan: billingState.plan,
      subscriptionStatus: billingState.subscriptionStatus,
      currentPeriodEnd: billingState.currentPeriodEnd,
      planCode: billingState.planCode,
      usage: {
        executionsThisMonth,
        maxExecutionsPerMonth: limit.maxExecutionsPerMonth,
        maxAiTokensPerMonth: limit.maxAiTokensPerMonth,
        maxActiveWorkflows: limit.maxActiveWorkflows,
        maxMembers: limit.maxMembers,
      },
      features: {
        hasDoctorAi: limit.hasDoctorAi,
        hasAiNextNode: limit.hasAiNextNode,
        hasPremiumTemplates: limit.hasPremiumTemplates,
      },
    })
  },
})

export const { GET } = handlers
