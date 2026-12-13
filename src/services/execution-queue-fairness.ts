/**
 * Execution queue fairness and poison-job dead-lettering.
 *
 * Phase 2 work package 2.4 — "Define per-organization fairness and
 * concurrency ceilings" and "Implement backpressure, queue saturation
 * behavior, poison-job handling, and dead-letter visibility using the
 * existing queue manager" (docs/PHASE_2_ADVANCED_AUTOMATION.md).
 *
 * Strictly additive: a new service beside the existing execution worker.
 * The queue manager, execution engine and lease RPC contract are unchanged.
 * The concurrency ceiling itself is enforced inside `claim_execution`
 * (migration 0110) so the count and the status transition are atomic; this
 * module resolves the ceiling for an organization and keeps the durable
 * bookkeeping that distinguishes backpressure from poison jobs.
 *
 * Semantics
 * - Concurrency ceiling: the maximum simultaneously RUNNING executions an
 *   organization may have, derived from its effective plan. When a worker
 *   picks up a pending execution and the org is at its ceiling, the claim
 *   RPC declines, the row stays pending, and the worker's pending-recovery
 *   loop republishes it on a later cycle, oldest first (FIFO fairness).
 *   Deferred executions never fail and never count against plan quotas.
 * - Backpressure is not poison: a ceiling deferral is recorded on the row
 *   (`queue_deferred_at`). The recovery loop republishes recently deferred
 *   rows without incrementing `queue_republish_count`, so waiting for
 *   capacity can never dead-letter an execution.
 * - Poison jobs: a pending row that cycles through the recovery loop more
 *   than the republish limit without ever being claimed (sustained handler
 *   or lookup failures while the queue and database both work) is terminally
 *   dead-lettered with a plaintext reason code and a sealed error message.
 *   It is visible to operators via GET /api/v1/executions/dead-letters and
 *   can be replayed through the existing replay endpoints.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { getEffectivePlan, type PlanTier } from '@/lib/plan-limits'
import { encodeSensitiveField } from './data-encryption'
import logger from '@/lib/logger'

/** Per-plan maximum of simultaneously running executions. null = unlimited. */
export const ORG_CONCURRENCY_CEILINGS: Record<PlanTier, number | null> = {
  free: 3,
  pro: 25,
  enterprise: null,
}

/** Default republish cycles before a stuck pending execution is dead-lettered (~2h at the 60s recovery cadence). */
export const DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS = 120

/** A deferral newer than this window marks the row as waiting for capacity, not failing. */
export const RECENT_QUEUE_DEFER_WINDOW_MS = 15 * 60_000

/** The only dead-letter reason written today; operators match on this code. */
export const DEAD_LETTER_REASON_QUEUE_REPUBLISH = 'queue_republish_limit'

/**
 * Resolve the concurrency ceiling for a plan. An explicit
 * EXECUTION_ORG_MAX_RUNNING overrides every plan (platform-wide operator
 * knob); values below 1 are ignored with a warning rather than clamping the
 * platform shut.
 */
export function resolveOrgConcurrencyCeiling(plan: PlanTier): number | null {
  const raw = process.env.EXECUTION_ORG_MAX_RUNNING
  if (raw !== undefined && raw !== '') {
    const parsed = Number.parseInt(raw, 10)
    if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed
    logger.warn({ value: raw }, 'Invalid EXECUTION_ORG_MAX_RUNNING; using the plan ceiling instead')
  }
  return ORG_CONCURRENCY_CEILINGS[plan] ?? null
}

/**
 * The republish limit for the recovery loop. Kept deliberately high so only
 * sustained structural failure cycles (minutes to hours of repeated failed
 * attempts with the queue and database both reachable) ever dead-letter a
 * run; transient infra outages exhaust nothing because failed scans and
 * failed requeues are not counted at all.
 */
export function maxQueueRepublishAttempts(): number {
  const raw = process.env.EXECUTION_QUEUE_REPUBLISH_LIMIT
  if (raw !== undefined && raw !== '') {
    const parsed = Number.parseInt(raw, 10)
    if (Number.isSafeInteger(parsed) && parsed >= 10) return parsed
    logger.warn({ value: raw }, 'Invalid EXECUTION_QUEUE_REPUBLISH_LIMIT; using the default')
  }
  return DEFAULT_MAX_QUEUE_REPUBLISH_ATTEMPTS
}

// ── In-memory lookups (local caching only; no external cache dependency) ────

interface CacheEntry<T> { value: T; expiresAt: number }

const PROJECT_ORG_CACHE_TTL_MS = 5 * 60_000
const CEILING_CACHE_TTL_MS = 60_000
const CACHE_MAX_ENTRIES = 10_000

const projectOrgCache = new Map<string, CacheEntry<string | null>>()
const ceilingCache = new Map<string, CacheEntry<number | null>>()

/** Test hook: clears both caches so assertions observe fresh lookups. */
export function __resetQueueFairnessCachesForTests(): void {
  projectOrgCache.clear()
  ceilingCache.clear()
}

/**
 * The organization a project belongs to. Project→org membership is
 * immutable in practice, so it is cached briefly to keep the per-claim
 * overhead at zero for warm projects. Lookup failures are not cached.
 */
async function lookupOrgIdForProject(projectId: string): Promise<string | null> {
  const cached = projectOrgCache.get(projectId)
  if (cached && cached.expiresAt > Date.now()) return cached.value

  let orgId: string | null = null
  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', projectId)
      .maybeSingle()
    if (error) throw error
    orgId = data && typeof (data as { org_id?: unknown }).org_id === 'string'
      ? String((data as { org_id: string }).org_id)
      : null
  } catch (error) {
    logger.error({ projectId, error }, 'Project organization lookup failed; refusing execution claim')
    throw new Error('Organization ownership is temporarily unavailable; execution claim refused')
  }

  if (!orgId) {
    logger.error({ projectId }, 'Project has no organization; refusing execution claim')
    throw new Error('Project organization could not be verified; execution claim refused')
  }

  if (projectOrgCache.size >= CACHE_MAX_ENTRIES) projectOrgCache.clear()
  projectOrgCache.set(projectId, { value: orgId, expiresAt: Date.now() + PROJECT_ORG_CACHE_TTL_MS })
  return orgId
}

/**
 * The concurrency ceiling to pass to claim_execution for a pending
 * execution of this project, or null only when a successfully verified
 * effective plan is unlimited. Ownership and plan lookup failures throw so
 * the worker can defer the pending run instead of silently bypassing limits.
 */
export async function getOrgConcurrencyCeilingForProject(projectId: string): Promise<number | null> {
  const orgId = await lookupOrgIdForProject(projectId)
  if (!orgId) return null

  const cached = ceilingCache.get(orgId)
  if (cached && cached.expiresAt > Date.now()) return cached.value

  let ceiling: number | null = null
  try {
    const { plan } = await getEffectivePlan(orgId)
    ceiling = resolveOrgConcurrencyCeiling(plan)
  } catch (error) {
    logger.error({ orgId, error }, 'Effective plan lookup failed; refusing execution claim')
    throw new Error('Organization execution policy is temporarily unavailable; execution claim refused')
  }

  if (ceilingCache.size >= CACHE_MAX_ENTRIES) ceilingCache.clear()
  ceilingCache.set(orgId, { value: ceiling, expiresAt: Date.now() + CEILING_CACHE_TTL_MS })
  return ceiling
}

// ── Durable bookkeeping for the recovery loop ───────────────────────────────

/**
 * Record that the queue deferred this execution because the organization is
 * at its concurrency ceiling. Guarded to still-pending rows, so a deferral
 * marker is never written over a row that another worker claimed in the
 * meantime. The recovery loop uses the marker to tell backpressure apart
 * from failure cycles.
 */
export async function noteQueueDeferral(executionId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from(TABLES.executions)
    .update({ queue_deferred_at: new Date().toISOString() })
    .eq('id', executionId)
    .eq('status', 'pending')
  if (error) {
    logger.warn({ executionId, error }, 'Failed to record the queue deferral marker')
  }
}

/**
 * Count one failed republish cycle for a still-pending execution. The
 * optimistic guards (status pending, count unchanged since the scan) make
 * overlapping recovery scans converge instead of double-counting; a losing
 * racer simply leaves the row for the next cycle.
 */
export async function incrementQueueRepublishCount(executionId: string, observedCount: number): Promise<boolean> {
  const observed = Number(observedCount)
  if (!Number.isSafeInteger(observed) || observed < 0) return false
  const { data, error } = await supabaseAdmin
    .from(TABLES.executions)
    .update({ queue_republish_count: observed + 1 })
    .eq('id', executionId)
    .eq('status', 'pending')
    .eq('queue_republish_count', observed)
    .select('id')
    .maybeSingle()
  if (error) {
    logger.warn({ executionId, error }, 'Failed to count a queue republish attempt')
    return false
  }
  return Boolean(data && (data as { id?: unknown }).id)
}

/**
 * Terminally dead-letter a stuck pending execution. Guarded to still-pending
 * rows: a row that was claimed, resumed or already failed between the scan
 * and this update is left exactly as it is. The error payload is sealed like
 * every other executions.error value and carries only a message and code —
 * no payloads, no secrets.
 */
export async function deadLetterExecution(executionId: string): Promise<boolean> {
  const limit = maxQueueRepublishAttempts()
  const { data, error } = await supabaseAdmin
    .from(TABLES.executions)
    .update({
      status: 'failed',
      dead_letter_reason: DEAD_LETTER_REASON_QUEUE_REPUBLISH,
      error: encodeSensitiveField('executions', 'error', {
        message: `Execution stayed pending through ${limit} queue republish attempts without being claimed and was dead-lettered. Replay the execution to retry.`,
        code: 'QUEUE_REPUBLISH_LIMIT',
      }),
      finished_at: new Date().toISOString(),
      worker_lease_id: null,
      worker_heartbeat_at: null,
    })
    .eq('id', executionId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle()
  if (error) {
    logger.error({ executionId, error }, 'Failed to dead-letter a stuck pending execution')
    return false
  }
  return Boolean(data && (data as { id?: unknown }).id)
}
