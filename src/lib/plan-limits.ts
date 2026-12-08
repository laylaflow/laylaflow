/**
 * Plan limits — Free / Pro / Enterprise enforcement.
 *
 * Reads the org's billing state from the database and decides whether
 * a new execution can start. Pure function — does not modify the
 * execution engine; the engine's API route calls this BEFORE
 * startExecution so the existing engine code is untouched.
 *
 * Strictly additive: a new file. No existing code is modified.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

import { PLAN_LIMITS, type PlanLimit, type PlanTier } from '@/lib/plan-limit-table'

export { PLAN_LIMITS }
export type { PlanLimit, PlanTier }

export interface OrgBillingState {
  orgId: string
  plan: PlanTier
  subscriptionStatus: 'active' | 'cancelled' | 'expired' | 'past_due' | null
  currentPeriodEnd: string | null
  planCode: string | null
}

export class QuotaVerificationError extends Error {
  readonly code = 'QUOTA_VERIFICATION_FAILED'
  constructor(message = 'Organization quota could not be verified') {
    super(message)
    this.name = 'QuotaVerificationError'
  }
}

export interface PlanLimitCheckResult {
  allowed: boolean
  reason?: string
  plan: PlanTier
  limit: PlanLimit
  /** Current month's execution count (for the UI). */
  executionsThisMonth: number
}

/**
 * Read the org's billing state from the database. Returns 'free' as
 * the default plan when the subscription is not active or the row
 * doesn't have the Paystack columns populated.
 */
export async function getOrgBillingState(orgId: string): Promise<OrgBillingState> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.organizations)
    .select('plan, subscription_status, current_period_end, plan_code')
    .eq('id', orgId)
    .maybeSingle()

  if (error || !data) {
    logger.error({ orgId, error }, 'Organization billing state could not be verified')
    throw new QuotaVerificationError()
  }

  const plan = (['free', 'pro', 'enterprise'] as const).includes(data.plan as PlanTier)
    ? (data.plan as PlanTier)
    : 'free'

  return {
    orgId,
    plan,
    subscriptionStatus: data.subscription_status ?? null,
    currentPeriodEnd: data.current_period_end ?? null,
    planCode: data.plan_code ?? null,
  }
}

/** Days a lapsed paid organization keeps its plan after the paid period ends, before it drops to Free. */
export const GRACE_DAYS = 7
const DAY_MS = 86_400_000

export interface GraceState {
  /** True from the end of the paid period until the grace window closes. */
  inGrace: boolean
  graceEndsAt: string | null
  /** Whole days left in the window (rounded up), or null when not in grace. */
  daysLeft: number | null
  /** Reminder milestone for the current day of the window: 0, 3 or 6 days after the period ended. Null between milestones. */
  reminderStage: 0 | 3 | 6 | null
}

const NO_GRACE: GraceState = { inGrace: false, graceEndsAt: null, daysLeft: null, reminderStage: null }

/** The paid period end of a lapsed subscription, or NaN when it is unknown. */
function lapsedPeriodEnd(state: Pick<OrgBillingState, 'subscriptionStatus' | 'currentPeriodEnd'>): number {
  const status = state.subscriptionStatus
  if (status !== 'cancelled' && status !== 'past_due' && status !== 'expired') return NaN
  return state.currentPeriodEnd ? Date.parse(state.currentPeriodEnd) : NaN
}

export function resolveGrace(state: Pick<OrgBillingState, 'subscriptionStatus' | 'currentPeriodEnd'>, now: Date = new Date()): GraceState {
  const end = lapsedPeriodEnd(state)
  if (!Number.isFinite(end) || end > now.getTime()) return NO_GRACE
  const graceEnd = end + GRACE_DAYS * DAY_MS
  if (graceEnd <= now.getTime()) return NO_GRACE
  const dayIndex = Math.floor((now.getTime() - end) / DAY_MS)
  return {
    inGrace: true,
    graceEndsAt: new Date(graceEnd).toISOString(),
    daysLeft: Math.max(1, Math.ceil((graceEnd - now.getTime()) / DAY_MS)),
    reminderStage: dayIndex === 0 ? 0 : dayIndex === 3 ? 3 : dayIndex === 6 ? 6 : null,
  }
}

/**
 * The plan an organization actually gets right now.
 *  - No subscription record (never paid, or the plan was set by hand): the stored plan is honored.
 *  - Active: the stored plan.
 *  - Cancelled, past due or expired: the stored plan until the paid period ends, then for a further
 *    GRACE_DAYS days of grace, then Free. Without a known period end a lapsed subscription is Free.
 *  - A status we do not know: Free.
 */
export function resolveEffectivePlan(state: Pick<OrgBillingState, 'plan' | 'subscriptionStatus' | 'currentPeriodEnd'>, now: Date = new Date()): PlanTier {
  const status = state.subscriptionStatus
  if (status === null || status === undefined || status === 'active') return state.plan
  const end = lapsedPeriodEnd(state)
  if (!Number.isFinite(end)) return 'free'
  // An expired subscription whose recorded period end is still ahead is inconsistent data; it gets no plan.
  if (status === 'expired' && end > now.getTime()) return 'free'
  return end + GRACE_DAYS * DAY_MS > now.getTime() ? state.plan : 'free'
}

/** Statuses where a lapsed plan is written back to Free, so every screen that reads `plan` agrees. */
const LAPSED_STATUSES = ['cancelled', 'past_due', 'expired']

async function orgProjectIds(orgId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
  if (error || !data?.length) return []
  return data.map(p => String((p as { id: unknown }).id))
}

/**
 * Downgrade to Free never deletes anything. Workflows beyond the Free active limit are switched off and
 * marked as paused by the plan, newest-edited kept on, so they can be switched back on after an upgrade.
 */
export async function pauseExcessForFree(orgId: string): Promise<number> {
  const max = PLAN_LIMITS.free.maxActiveWorkflows
  if (max === null) return 0
  const projectIds = await orgProjectIds(orgId)
  if (!projectIds.length) return 0
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id')
    .in('project_id', projectIds)
    .eq('is_active', true)
    .order('updated_at', { ascending: false })
  if (error || !data || data.length <= max) return 0
  const excess = data.slice(max).map(w => String((w as { id: unknown }).id))
  const { error: updateError } = await supabaseAdmin
    .from(TABLES.workflows)
    .update({ is_active: false, paused_by_plan: true })
    .in('id', excess)
  if (updateError) {
    logger.warn({ orgId, error: updateError }, 'Could not pause workflows above the Free limit')
    return 0
  }
  return excess.length
}

/** The reason stored on an event subscription that the plan paused, so it is told apart from a failure pause. */
export const PLAN_PAUSE_REASON = 'plan_limit'

/**
 * Downgrade to Free pauses event subscriptions above the Free limit and never deletes them. The oldest
 * subscriptions stay active. Paused ones keep their endpoint, secret and history and can be switched back on
 * after an upgrade. Failures are logged and never block the caller.
 */
export async function pauseExcessSubscriptionsForFree(orgId: string): Promise<number> {
  try {
    const max = PLAN_LIMITS.free.maxWebhookSubscriptions
    if (max === null) return 0
    const { data, error } = await supabaseAdmin
      .from(TABLES.event_subscriptions)
      .select('id')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .order('created_at', { ascending: true })
    if (error || !data || data.length <= max) return 0
    const excess = data.slice(max).map(s => String((s as { id: unknown }).id))
    const { error: updateError } = await supabaseAdmin
      .from(TABLES.event_subscriptions)
      .update({ status: 'paused', paused_at: new Date().toISOString(), paused_reason: PLAN_PAUSE_REASON })
      .in('id', excess)
    if (updateError) {
      logger.warn({ orgId, error: updateError }, 'Could not pause event subscriptions above the Free limit')
      return 0
    }
    return excess.length
  } catch (error) {
    logger.warn({ orgId, error }, 'Pausing event subscriptions above the Free limit failed')
    return 0
  }
}

/** After a paid plan is granted, switch back on the subscriptions the plan had paused, up to the plan's limit. */
export async function restorePlanPausedSubscriptions(orgId: string, plan: PlanTier): Promise<number> {
  try {
    const max = PLAN_LIMITS[plan].maxWebhookSubscriptions
    const { data: paused, error } = await supabaseAdmin
      .from(TABLES.event_subscriptions)
      .select('id')
      .eq('org_id', orgId)
      .eq('status', 'paused')
      .eq('paused_reason', PLAN_PAUSE_REASON)
      .order('created_at', { ascending: true })
    if (error || !paused?.length) return 0
    let room = paused.length
    if (max !== null) {
      const { count } = await supabaseAdmin
        .from(TABLES.event_subscriptions)
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .eq('status', 'active')
      room = Math.max(0, max - (count ?? 0))
    }
    const ids = paused.slice(0, room).map(s => String((s as { id: unknown }).id))
    if (!ids.length) return 0
    const { error: updateError } = await supabaseAdmin
      .from(TABLES.event_subscriptions)
      .update({ status: 'active', paused_at: null, paused_reason: null, consecutive_failures: 0 })
      .in('id', ids)
    if (updateError) {
      logger.warn({ orgId, error: updateError }, 'Could not restore plan-paused event subscriptions')
      return 0
    }
    return ids.length
  } catch (error) {
    logger.warn({ orgId, error }, 'Restoring plan-paused event subscriptions failed')
    return 0
  }
}

/**
 * A workflow the plan paused carries paused_by_plan. Once a person switches a workflow on or off themselves the flag
 * no longer describes what happened, and a later upgrade must not switch on a workflow they turned off. Best effort:
 * a failure is logged and never fails the update. Returns whether a flag was cleared.
 */
export async function clearPlanPauseFlag(workflowId: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.workflows)
      .update({ paused_by_plan: false })
      .eq('id', workflowId)
      .eq('paused_by_plan', true)
      .select('id')
    if (error) {
      logger.warn({ workflowId, error }, 'Could not clear the plan pause flag')
      return false
    }
    return Array.isArray(data) ? data.length > 0 : false
  } catch (error) {
    logger.warn({ workflowId, error }, 'Clearing the plan pause flag failed')
    return false
  }
}

/** After a paid plan is granted, switch back on the workflows the plan had paused, up to the new plan's limit. */
export async function restorePlanPausedWorkflows(orgId: string, plan: PlanTier): Promise<number> {
  // Subscriptions the plan paused come back with the workflows, so every billing webhook restores both.
  await restorePlanPausedSubscriptions(orgId, plan)
  try {
    const max = PLAN_LIMITS[plan].maxActiveWorkflows
    const projectIds = await orgProjectIds(orgId)
    if (!projectIds.length) return 0
    const { data: paused, error } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('id')
      .in('project_id', projectIds)
      .eq('paused_by_plan', true)
      .eq('is_active', false)
      .eq('is_valid', true)
      .order('updated_at', { ascending: false })
    if (error || !paused?.length) return 0
    let room = paused.length
    if (max !== null) {
      const { count } = await supabaseAdmin
        .from(TABLES.workflows)
        .select('id', { count: 'exact', head: true })
        .in('project_id', projectIds)
        .eq('is_active', true)
      room = Math.max(0, max - (count ?? 0))
    }
    const ids = paused.slice(0, room).map(w => String((w as { id: unknown }).id))
    if (!ids.length) return 0
    const { error: updateError } = await supabaseAdmin
      .from(TABLES.workflows)
      .update({ is_active: true, paused_by_plan: false })
      .in('id', ids)
    if (updateError) {
      logger.warn({ orgId, error: updateError }, 'Could not restore plan-paused workflows')
      return 0
    }
    return ids.length
  } catch (error) {
    logger.warn({ orgId, error }, 'Restoring plan-paused workflows failed')
    return 0
  }
}

/**
 * The organization's billing state, the plan it effectively has, and its grace window. When the paid period
 * and the grace window of a cancelled, past-due or expired organization have both ended, its stored plan is
 * set to Free and workflows above the Free limit are paused (never deleted). There is no scheduled job for
 * this: it happens the first time anything asks.
 */
export async function getEffectivePlan(orgId: string): Promise<{ plan: PlanTier; state: OrgBillingState; grace: GraceState }> {
  const state = await getOrgBillingState(orgId)
  const plan = resolveEffectivePlan(state)
  const grace = resolveGrace(state)
  if (plan === 'free' && state.plan !== 'free' && state.subscriptionStatus && LAPSED_STATUSES.includes(state.subscriptionStatus)) {
    const { error } = await supabaseAdmin.from(TABLES.organizations).update({ plan: 'free' }).eq('id', orgId)
    if (error) logger.warn({ orgId, error }, 'Could not write the lapsed plan back to Free')
    else {
      try {
        await pauseExcessForFree(orgId)
      } catch (pauseError) {
        logger.warn({ orgId, error: pauseError }, 'Pausing workflows above the Free limit failed')
      }
      await pauseExcessSubscriptionsForFree(orgId)
    }
  }
  return { plan, state, grace }
}

/**
 * Count the org's executions in the current calendar month. Used by
 * both the plan-limits check (to enforce the cap) and the billing
 * dashboard UI (to show usage).
 */
export async function countExecutionsThisMonth(orgId: string): Promise<number> {
  // Executions carry a project_id and projects carry the org_id, so find the org's projects first and
  // count only their executions. (Counting every execution would let other organizations use up this one's limit.)
  const { data: projects, error: projectError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('org_id', orgId)
  if (projectError) {
    logger.error({ orgId, error: projectError }, 'Organization projects could not be loaded for execution quota verification')
    throw new QuotaVerificationError()
  }
  if (!projects?.length) return 0
  const projectIds = projects.map(p => String((p as { id: unknown }).id))

  const now = new Date()
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
  const { count, error } = await supabaseAdmin
    .from(TABLES.executions)
    .select('id', { count: 'exact', head: true })
    .in('project_id', projectIds)
    .gte('created_at', startOfMonth)
    // One root workflow start consumes one run credit. Child workflows and
    // failed-run replays (including continue-from-step) are not new credits.
    .is('parent_execution_id', null)
    .is('replay_of', null)
  if (error || count === null) {
    logger.error({ orgId, error }, 'Monthly execution usage could not be verified')
    throw new QuotaVerificationError()
  }
  return count
}

/**
 * Check whether the org can start a new execution under its plan.
 *
 * Returns { allowed: true } when the org is within its plan limits.
 * Returns { allowed: false, reason } when the org has exceeded a
 * limit — the caller should surface the reason to the user.
 *
 * This function is called by the execution API route BEFORE
 * startExecution, so the existing engine code is never modified.
 */
export async function checkPlanLimit(orgId: string): Promise<PlanLimitCheckResult> {
  const { plan: effectivePlan } = await getEffectivePlan(orgId)
  const effectiveLimit = PLAN_LIMITS[effectivePlan]

  // Count this month's executions.
  const executionsThisMonth = await countExecutionsThisMonth(orgId)

  // Check the execution cap.
  if (
    effectiveLimit.maxExecutionsPerMonth !== null &&
    executionsThisMonth >= effectiveLimit.maxExecutionsPerMonth
  ) {
    return {
      allowed: false,
      reason: `You've reached the ${effectivePlan} plan limit of ${effectiveLimit.maxExecutionsPerMonth} executions per month. Upgrade to continue.`,
      plan: effectivePlan,
      limit: effectiveLimit,
      executionsThisMonth,
    }
  }

  return {
    allowed: true,
    plan: effectivePlan,
    limit: effectiveLimit,
    executionsThisMonth,
  }
}

/** The same run check for a trigger that only knows its project. Missing projects fail closed. */
export async function checkPlanLimitForProject(projectId: string): Promise<PlanLimitCheckResult> {
  const { data, error } = await supabaseAdmin.from(TABLES.projects).select('org_id').eq('id', projectId).maybeSingle()
  if (error || !data) {
    logger.error({ projectId, error }, 'Project could not be resolved for execution quota verification')
    throw new QuotaVerificationError()
  }
  const orgId = (data as { org_id?: unknown }).org_id
  if (typeof orgId !== 'string' || !orgId) throw new QuotaVerificationError()
  return checkPlanLimit(orgId)
}

export interface ActiveWorkflowCheck { allowed: boolean; reason?: string; plan: PlanTier; active: number; max: number | null }

/** Can the organization turn on one more workflow under its plan? Call it only when a workflow is being switched on. */
export async function checkActiveWorkflowLimit(orgId: string): Promise<ActiveWorkflowCheck> {
  const { plan } = await getEffectivePlan(orgId)
  const max = PLAN_LIMITS[plan].maxActiveWorkflows
  if (max === null) return { allowed: true, plan, active: 0, max }
  const { data: projects, error: projectError } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
  if (projectError) {
    logger.error({ orgId, error: projectError }, 'Active workflow quota projects could not be loaded')
    throw new QuotaVerificationError()
  }
  if (!projects?.length) return { allowed: true, plan, active: 0, max }
  const { count, error } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id', { count: 'exact', head: true })
    .in('project_id', projects.map(p => String((p as { id: unknown }).id)))
    .eq('is_active', true)
  if (error || count === null) {
    logger.error({ orgId, error }, 'Active workflow usage could not be verified')
    throw new QuotaVerificationError()
  }
  if (count >= max) {
    return { allowed: false, plan, active: count, max, reason: `Your ${plan === 'free' ? 'Free' : plan} plan allows ${max} active workflows. Turn one off, or upgrade to turn on more.` }
  }
  return { allowed: true, plan, active: count, max }
}

export interface DataStoreCheck { allowed: boolean; plan: PlanTier; count: number; max: number | null; reason?: string }

export async function checkDataStoreLimit(orgId: string): Promise<DataStoreCheck> {
  const { plan } = await getEffectivePlan(orgId)
  const max = PLAN_LIMITS[plan].maxDataStores
  if (max === null) return { allowed: true, plan, count: 0, max }
  const { count, error } = await supabaseAdmin
    .from(TABLES.data_stores)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
  if (error || count === null) {
    logger.error({ orgId, error }, 'Organization quota usage could not be verified')
    throw new QuotaVerificationError()
  }
  if (count >= max) {
    return { allowed: false, plan, count, max, reason: `Your ${plan === 'free' ? 'Free' : plan} plan allows ${max} data stores. Delete one, or upgrade to create more.` }
  }
  return { allowed: true, plan, count, max }
}

export interface MemberCheck { allowed: boolean; plan: PlanTier; count: number; max: number | null; reason?: string }

/**
 * Cap on members per organization, counting people who joined and people with a pending invitation.
 * Over the cap after a downgrade nobody loses access. Only new invitations are refused.
 */
export async function checkMemberLimit(orgId: string): Promise<MemberCheck> {
  const { plan } = await getEffectivePlan(orgId)
  const max = PLAN_LIMITS[plan].maxMembers
  if (max === null) return { allowed: true, plan, count: 0, max }
  const { count, error } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .in('status', ['active', 'invited'])
  if (error || count === null) {
    logger.error({ orgId, error }, 'Organization quota usage could not be verified')
    throw new QuotaVerificationError()
  }
  if (count >= max) {
    return { allowed: false, plan, count, max, reason: `Your ${plan === 'free' ? 'Free' : plan} plan allows ${max} members. Remove someone, or upgrade to invite more.` }
  }
  return { allowed: true, plan, count, max }
}

export interface DataStoreWriteCheck { allowed: boolean; reason?: string }

/**
 * After a downgrade the oldest stores up to the plan's limit stay writable. Any other store is read only:
 * its data stays readable and rows can still be deleted, but new writes are refused until an upgrade.
 */
export async function checkDataStoreWritable(orgId: string, storeId: string): Promise<DataStoreWriteCheck> {
  const { plan } = await getEffectivePlan(orgId)
  const max = PLAN_LIMITS[plan].maxDataStores
  if (max === null) return { allowed: true }
  const { data, error } = await supabaseAdmin
    .from(TABLES.data_stores)
    .select('id')
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
  if (error || !data) {
    logger.error({ orgId, storeId, error }, 'Data Store write entitlement could not be verified')
    throw new QuotaVerificationError()
  }
  const position = data.findIndex(s => String((s as { id: unknown }).id) === storeId)
  if (position >= max) {
    return { allowed: false, reason: `This data store is read only on the ${plan === 'free' ? 'Free' : plan} plan, which allows ${max} writable data stores. Upgrade to write to it again.` }
  }
  return { allowed: true }
}

/** Whether an event subscription may be switched on: the org must have room among its active subscriptions. */
export async function checkSubscriptionCanResume(orgId: string, subscriptionId: string): Promise<WebhookSubscriptionCheck> {
  const { plan } = await getEffectivePlan(orgId)
  const max = PLAN_LIMITS[plan].maxWebhookSubscriptions
  if (max === null) return { allowed: true, plan, count: 0, max }
  const { count, error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .eq('status', 'active')
    .neq('id', subscriptionId)
  if (error || count === null) {
    logger.error({ orgId, error }, 'Organization quota usage could not be verified')
    throw new QuotaVerificationError()
  }
  if (count >= max) {
    return { allowed: false, plan, count, max, reason: `Your ${plan === 'free' ? 'Free' : plan} plan allows ${max} active event subscriptions. Turn one off, or upgrade to turn on more.` }
  }
  return { allowed: true, plan, count, max }
}

export interface WebhookSubscriptionCheck { allowed: boolean; plan: PlanTier; count: number; max: number | null; reason?: string }

/** Cap on native event subscriptions (webhook endpoints) per organization. */
export async function checkWebhookSubscriptionLimit(orgId: string): Promise<WebhookSubscriptionCheck> {
  const { plan } = await getEffectivePlan(orgId)
  const max = PLAN_LIMITS[plan].maxWebhookSubscriptions
  if (max === null) return { allowed: true, plan, count: 0, max }
  const { count, error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
  if (error || count === null) {
    logger.error({ orgId, error }, 'Organization quota usage could not be verified')
    throw new QuotaVerificationError()
  }
  if (count >= max) {
    return { allowed: false, plan, count, max, reason: `Your ${plan === 'free' ? 'Free' : plan} plan allows ${max} event subscriptions. Delete one, or upgrade to create more.` }
  }
  return { allowed: true, plan, count, max }
}

export interface AiMonthlyUsage { plan: PlanTier; max: number | null; used: number; remaining: number | null }

export class AiMonthlyUsageUnavailableError extends Error {
  readonly code = 'AI_MONTHLY_USAGE_UNAVAILABLE'
  constructor() {
    super('AI monthly usage could not be verified; the run was blocked')
    this.name = 'AiMonthlyUsageUnavailableError'
  }
}

export function getAiMonthStart(): string {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

/** AI tokens used or reserved this month, whatever the plan. Null when it cannot be read. */
export async function getAiTokensThisMonth(orgId: string): Promise<number | null> {
  try {
    const { data, error } = await supabaseAdmin.rpc('get_ai_month_usage', { p_org_id: orgId, p_since: getAiMonthStart() })
    const used = Number(data)
    return !error && Number.isFinite(used) ? used : null
  } catch {
    return null
  }
}

/**
 * AI tokens this organization has used or reserved this month, against its plan's monthly cap.
 * This is used by the reservation path, so an unreadable monthly ledger must fail closed.
 */
export async function getAiMonthlyUsage(orgId: string): Promise<AiMonthlyUsage> {
  try {
    const { plan } = await getEffectivePlan(orgId)
    const max = PLAN_LIMITS[plan].maxAiTokensPerMonth
    if (max === null) return { plan, max, used: 0, remaining: null }
    const { data, error } = await supabaseAdmin.rpc('get_ai_month_usage', { p_org_id: orgId, p_since: getAiMonthStart() })
    const used = Number(data)
    if (error || !Number.isFinite(used)) {
      logger.error({ orgId, error }, 'Monthly AI usage could not be verified; blocking AI reservations')
      throw new AiMonthlyUsageUnavailableError()
    }
    return { plan, max, used, remaining: Math.max(0, max - used) }
  } catch (error) {
    if (error instanceof AiMonthlyUsageUnavailableError) throw error
    logger.error({ orgId, error }, 'Monthly AI usage check failed; blocking AI reservations')
    throw new AiMonthlyUsageUnavailableError()
  }
}

export function aiMonthlyMessage(usage: AiMonthlyUsage): string {
  const name = usage.plan === 'free' ? 'Free' : usage.plan === 'pro' ? 'Pro' : 'Enterprise'
  return `Your ${name} plan includes ${(usage.max ?? 0).toLocaleString('en-US')} AI tokens a month and ${usage.used.toLocaleString('en-US')} are used or reserved. Upgrade for more, or wait until the 1st of next month.`
}
