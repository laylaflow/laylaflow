import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

/**
 * Organization-wide emergency stop.
 *
 * Pausing sets organizations.automation_paused_at. The database function claim_execution (migration 0244)
 * then refuses every claim for that organization, so no worker starts or resumes a run. Optionally the
 * runs that are active right now are cancelled too, which is what makes the stop immediate.
 */

export const AUTOMATION_PAUSED_CODE = 'AUTOMATION_PAUSED'
export const AUTOMATION_PAUSED_MESSAGE = 'Automation is paused for this organization. An owner or admin can resume it in Settings.'
export const PAUSE_REASON_MAX_LENGTH = 300
/** Cancelling is bounded so one request cannot run for minutes; the response says how many were left. */
export const PAUSE_CANCEL_BATCH = 200
const ACTIVE_STATUSES = ['pending', 'running', 'waiting', 'interrupted'] as const

export interface AutomationPauseState {
  paused: boolean
  pausedAt: string | null
  pausedBy: string | null
  reason: string | null
}

export function normalizePauseReason(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // Strip control characters so the reason is safe to show in the interface and audit trail.
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned ? cleaned.slice(0, PAUSE_REASON_MAX_LENGTH) : null
}

function toState(row: Record<string, unknown> | null): AutomationPauseState {
  const pausedAt = typeof row?.automation_paused_at === 'string' ? row.automation_paused_at : null
  return {
    paused: pausedAt !== null,
    pausedAt,
    pausedBy: typeof row?.automation_paused_by === 'string' ? row.automation_paused_by : null,
    reason: typeof row?.automation_pause_reason === 'string' ? row.automation_pause_reason : null,
  }
}

export async function getAutomationPauseState(orgId: string): Promise<AutomationPauseState> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.organizations)
    .select('automation_paused_at, automation_paused_by, automation_pause_reason')
    .eq('id', orgId)
    .maybeSingle()
  if (error) throw error
  return toState(data as Record<string, unknown> | null)
}

/** Fails closed: when the state cannot be read, callers that start new work should treat the organization as paused. */
export async function isAutomationPaused(orgId: string): Promise<boolean> {
  try {
    return (await getAutomationPauseState(orgId)).paused
  } catch (error) {
    logger.error({ orgId, error }, 'Could not read the automation pause state; treating the organization as paused')
    return true
  }
}

export interface PauseResult extends AutomationPauseState {
  cancelled: number
  cancelFailed: number
  /** Active runs beyond the batch limit; call pause again with cancelActive to continue. */
  remaining: number
}

export async function pauseOrgAutomation(
  orgId: string,
  userId: string,
  options: { reason?: unknown; cancelActive?: boolean } = {},
): Promise<PauseResult> {
  const reason = normalizePauseReason(options.reason)
  const { data: current, error: readError } = await supabaseAdmin
    .from(TABLES.organizations)
    .select('automation_paused_at, automation_paused_by, automation_pause_reason')
    .eq('id', orgId)
    .maybeSingle()
  if (readError) throw readError

  // An organization that is already paused keeps its original time, person and reason.
  let state = toState(current as Record<string, unknown> | null)
  if (!state.paused) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.organizations)
      .update({ automation_paused_at: new Date().toISOString(), automation_paused_by: userId, automation_pause_reason: reason })
      .eq('id', orgId)
      .is('automation_paused_at', null)
      .select('automation_paused_at, automation_paused_by, automation_pause_reason')
      .maybeSingle()
    if (error) throw error
    state = data ? toState(data as Record<string, unknown>) : await getAutomationPauseState(orgId)
  }

  let cancelled = 0
  let cancelFailed = 0
  let remaining = 0
  if (options.cancelActive) {
    const { data: projects, error: projectError } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
    if (projectError) throw projectError
    const projectIds = (projects ?? []).map((p: Record<string, unknown>) => String(p.id))
    if (projectIds.length > 0) {
      // Root runs only: cancelling a root cancels its whole tree atomically.
      const { data: runs, error: runsError } = await supabaseAdmin
        .from(TABLES.executions)
        .select('id')
        .in('project_id', projectIds)
        .in('status', [...ACTIVE_STATUSES])
        .is('parent_execution_id', null)
        .order('created_at', { ascending: true })
        .limit(PAUSE_CANCEL_BATCH + 1)
      if (runsError) throw runsError
      const ids = (runs ?? []).map((r: Record<string, unknown>) => String(r.id))
      remaining = Math.max(0, ids.length - PAUSE_CANCEL_BATCH)
      // Loaded here because the execution engine reaches agent code that checks the pause state.
      const { cancelExecution } = await import('./execution-engine')
      for (const id of ids.slice(0, PAUSE_CANCEL_BATCH)) {
        try {
          await cancelExecution(id)
          cancelled += 1
        } catch (error) {
          cancelFailed += 1
          logger.warn({ orgId, executionId: id, error }, 'Could not cancel an active run during the emergency stop')
        }
      }
    }
  }
  logger.warn({ orgId, userId, cancelled, cancelFailed, remaining }, 'Organization automation paused')
  return { ...state, cancelled, cancelFailed, remaining }
}

export async function resumeOrgAutomation(orgId: string): Promise<AutomationPauseState> {
  const { error } = await supabaseAdmin
    .from(TABLES.organizations)
    .update({ automation_paused_at: null, automation_paused_by: null, automation_pause_reason: null })
    .eq('id', orgId)
  if (error) throw error
  logger.warn({ orgId }, 'Organization automation resumed')
  return { paused: false, pausedAt: null, pausedBy: null, reason: null }
}
