import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import type { diagnoseExecution } from './execution-diagnosis'

/**
 * Automatic failure diagnosis (opt-in).
 *
 * For organizations that switched on `settings.autoDiagnose`, a failed root execution is diagnosed without anyone
 * pressing a button: the same diagnosis the Diagnose button runs (redacted evidence, org model policy, daily token
 * budget, narrow repair diff, saved as an incident). A person still has to review any proposed repair, and nothing is
 * ever applied automatically. It is opt-in because every diagnosis sends redacted run data to the model provider and
 * spends tokens.
 *
 * Bounded on purpose: a few per sweep, a cap per organization per day, only recent failures, never while the
 * organization is paused, and each execution is claimed (a row written) BEFORE the model is called, so a crash, a
 * restart or a second worker can never diagnose and pay for the same failure twice. A failed attempt is not retried.
 */

export const AUTO_DIAGNOSIS_INTERVAL_MS = 2 * 60 * 1000
export const AUTO_DIAGNOSIS_PER_SWEEP = 5
export const AUTO_DIAGNOSIS_PER_ORG_PER_DAY = 10
/** Leave a failure alone for a minute first, so retries and the failure alert settle. */
export const AUTO_DIAGNOSIS_MIN_AGE_MS = 60 * 1000
export const AUTO_DIAGNOSIS_LOOKBACK_MS = 6 * 60 * 60 * 1000
const MAX_ORGS = 50
const CANDIDATES_PER_ORG = 10

let timer: ReturnType<typeof setInterval> | null = null
let running = false

export function startAutoDiagnosisSweep(): void {
  void sweepAutoDiagnosis()
  timer = setInterval(() => { void sweepAutoDiagnosis() }, AUTO_DIAGNOSIS_INTERVAL_MS)
  if (timer.unref) timer.unref()
  logger.info({ intervalMs: AUTO_DIAGNOSIS_INTERVAL_MS }, 'Auto diagnosis sweep started')
}

export function stopAutoDiagnosisSweep(): void {
  if (timer) { clearInterval(timer); timer = null; logger.info('Auto diagnosis sweep stopped') }
}

/** True only for an explicit boolean true, so a missing or odd value never turns spending on. */
export function autoDiagnoseEnabled(settings: unknown): boolean {
  return Boolean(settings && typeof settings === 'object' && (settings as Record<string, unknown>).autoDiagnose === true)
}

/** Returns how many executions were diagnosed this sweep. Never throws. */
export interface AutoDiagnosisDeps { diagnose?: typeof diagnoseExecution }

export async function sweepAutoDiagnosis(deps: AutoDiagnosisDeps = {}): Promise<number> {
  if (running) return 0
  running = true
  let diagnosed = 0
  try {
    const { data: orgs, error } = await supabaseAdmin
      .from(TABLES.organizations)
      .select('id, settings, automation_paused_at')
      .filter('settings->>autoDiagnose', 'eq', 'true')
      .limit(MAX_ORGS)
    if (error || !orgs) return 0

    for (const org of orgs as Array<Record<string, unknown>>) {
      if (diagnosed >= AUTO_DIAGNOSIS_PER_SWEEP) break
      if (!autoDiagnoseEnabled(org.settings) || org.automation_paused_at) continue
      diagnosed += await diagnoseOrg(String(org.id), AUTO_DIAGNOSIS_PER_SWEEP - diagnosed, deps.diagnose ?? (await import('./execution-diagnosis')).diagnoseExecution)
    }
  } catch (error) {
    logger.error({ error }, 'Auto diagnosis sweep failed')
  } finally {
    running = false
  }
  return diagnosed
}

async function diagnoseOrg(orgId: string, allowance: number, diagnose: typeof diagnoseExecution): Promise<number> {
  try {
    const sinceDay = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count: usedToday, error: countError } = await supabaseAdmin
      .from('execution_diagnosis_attempts').select('execution_id', { count: 'exact', head: true }).eq('org_id', orgId).gte('attempted_at', sinceDay)
    if (countError) return 0
    const room = Math.min(allowance, AUTO_DIAGNOSIS_PER_ORG_PER_DAY - (usedToday ?? 0))
    if (room <= 0) return 0

    // The incident needs an active member as requester. The organization's owner is the right default: it also keeps
    // the two-person review rule (a different owner or admin must approve when there is one).
    const { data: owner } = await supabaseAdmin
      .from(TABLES.organization_members).select('user_id').eq('org_id', orgId).eq('role', 'owner').eq('status', 'active').not('user_id', 'is', null).order('created_at', { ascending: true }).limit(1).maybeSingle()
    if (!owner?.user_id) return 0

    const { data: projects } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
    const projectIds = (projects ?? []).map((p: Record<string, unknown>) => String(p.id))
    if (projectIds.length === 0) return 0

    const now = Date.now()
    const { data: failed, error: failedError } = await supabaseAdmin
      .from(TABLES.executions)
      .select('*')
      .in('project_id', projectIds)
      .in('status', ['failed', 'timeout'])
      .is('parent_execution_id', null)
      .gte('finished_at', new Date(now - AUTO_DIAGNOSIS_LOOKBACK_MS).toISOString())
      .lte('finished_at', new Date(now - AUTO_DIAGNOSIS_MIN_AGE_MS).toISOString())
      .order('finished_at', { ascending: false })
      .limit(CANDIDATES_PER_ORG)
    if (failedError || !failed || failed.length === 0) return 0

    const { data: already } = await supabaseAdmin
      .from('execution_diagnosis_attempts').select('execution_id').in('execution_id', failed.map((row: Record<string, unknown>) => String(row.id)))
    const seen = new Set((already ?? []).map((row: Record<string, unknown>) => String(row.execution_id)))

    let done = 0
    for (const execution of failed as Array<Record<string, unknown>>) {
      if (done >= room) break
      const executionId = String(execution.id)
      if (seen.has(executionId)) continue
      // Claim first. A duplicate key means another worker (or an earlier sweep) already has it.
      const { error: claimError } = await supabaseAdmin.from('execution_diagnosis_attempts').insert({ execution_id: executionId, org_id: orgId })
      if (claimError) continue
      done += 1

      let outcomeLabel = 'error'
      let incidentId: string | null = null
      try {
        const outcome = await diagnose({ orgId, actorId: String(owner.user_id), execution, source: 'auto' })
        if (outcome.ok) {
          outcomeLabel = 'incident'
          const id = (outcome.incident as Record<string, unknown>).id
          incidentId = typeof id === 'string' ? id : null
        } else {
          outcomeLabel = `skipped:${outcome.code ?? outcome.kind}`.slice(0, 80)
        }
      } catch (error) {
        logger.error({ error, orgId, executionId }, 'Automatic diagnosis threw')
      }
      await supabaseAdmin.from('execution_diagnosis_attempts').update({ outcome: outcomeLabel, incident_id: incidentId }).eq('execution_id', executionId)
    }
    if (done > 0) logger.info({ orgId, attempted: done }, 'Automatic failure diagnosis ran')
    return done
  } catch (error) {
    logger.error({ error, orgId }, 'Automatic diagnosis failed for an organization')
    return 0
  }
}
