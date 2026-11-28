/**
 * Which templates each plan can use. Pure, shared by the gallery (to show a
 * lock) and the server (to decide whether to send the steps).
 */

export type OrgPlan = 'free' | 'pro' | 'enterprise'

/** Premium templates every plan can use, as a free taste. Decision by the product owner. */
export const FREE_PREMIUM_TEMPLATE_IDS: readonly string[] = [
  'ai-lead-scoring-routing',
  'product-review-summarization',
  'multi-channel-content-atomization',
  'incident-triage-root-cause',
]

/** Plans that unlock every premium template. */
export const PREMIUM_PLANS: readonly OrgPlan[] = ['pro', 'enterprise']

/** An unknown or missing plan counts as free, so a bad value never unlocks anything. */
export function normalizePlan(plan: unknown): OrgPlan {
  return plan === 'pro' || plan === 'enterprise' ? plan : 'free'
}

export function canUseTemplate(plan: unknown, template: { id: string; premium?: boolean }): boolean {
  if (!template.premium) return true
  if (PREMIUM_PLANS.includes(normalizePlan(plan))) return true
  return FREE_PREMIUM_TEMPLATE_IDS.includes(template.id)
}
