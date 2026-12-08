// ===== Virtual Office — run worker and recovery sweep =====
//
// The worker claims a queued run (one winner), keeps a heartbeat while it walks,
// and records a plain failure if anything unexpected escapes. The sweep covers
// what a crash leaves behind: queued runs nobody picked up are republished, and
// runs whose worker stopped beating are ended as failed with an honest message
// (never silently re-run, because a step may already have sent something).

import { sweepOfficeApprovalAlerts } from './office-approval-alerts'
import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { createWorker } from '@/services/queue-manager'
import { OFFICE_RUN_QUEUE, officeRunDispatch, publishOfficeRun } from './office-run-queue'
import { failOfficeRun, resumeInterruptedOfficeRun, runQueuedApprovalResume, runQueuedGraphStart, runQueuedInterruptedResume } from './office-node-engine'
import { AUTO_RESUME_MAX } from './office-resume-safety'
import { OFFICE_RUN_MAX_ATTEMPTS, claimQueuedRun, recordEvent, touchRunHeartbeat } from './office-runs'

type Row = Record<string, unknown>

export const HEARTBEAT_INTERVAL_MS = 30_000
/** A queued run nobody claimed for this long is published again. */
export const QUEUED_STALE_MS = 45_000
/** A running run whose worker has not beaten for this long is treated as interrupted. */
export const RUNNING_STALE_MS = 3 * 60_000
/** Runs from before heartbeats existed (no beat at all) get this much time. */
export const LEGACY_RUNNING_STALE_MS = 15 * 60_000
const SWEEP_INTERVAL_MS = 30_000
const SWEEP_BATCH = 50

export const INTERRUPTED_MESSAGE = 'This run was interrupted because the worker restarted or stopped while it was running. Steps that finished are in the trace. Check the destination app before running it again, since a step may already have gone out.'

export async function handleOfficeRunJob(job: { id: string; data: Record<string, unknown> }): Promise<void> {
  const orgId = typeof job.data.orgId === 'string' ? job.data.orgId : ''
  const runId = typeof job.data.runId === 'string' ? job.data.runId : ''
  if (!orgId || !runId) {
    logger.warn({ jobId: job.id }, 'Office run job is missing orgId or runId')
    return
  }
  const workerId = `ofw-${crypto.randomUUID()}`
  // One worker wins the run; a duplicate job for a run that is already going (or done) stops here.
  const claimed = await claimQueuedRun(orgId, runId, workerId)
  if (!claimed) return

  const beat = setInterval(() => { void touchRunHeartbeat(orgId, runId, workerId) }, HEARTBEAT_INTERVAL_MS)
  if (typeof beat.unref === 'function') beat.unref()
  try {
    if (claimed.job.kind === 'start') await runQueuedGraphStart(orgId, runId, claimed.job)
    else if (claimed.job.kind === 'resume') await runQueuedApprovalResume(orgId, runId, claimed.job)
    else if (claimed.job.kind === 'resume_failed') await runQueuedInterruptedResume(orgId, runId, claimed.job)
    else await failOfficeRun(orgId, runId, 'This run had no instructions to carry out. Nothing ran.')
  } catch (error) {
    logger.error({ orgId, runId, error }, 'Office run crashed')
    try {
      await failOfficeRun(orgId, runId, `The run stopped because of an unexpected error: ${error instanceof Error ? error.message : 'unknown error'}. Steps that finished are in the trace. Check the destination app before running it again.`)
    } catch (recordError) {
      logger.error({ orgId, runId, error: recordError }, 'Could not record the office run failure')
    }
  } finally {
    clearInterval(beat)
  }
}

/** End a run whose worker is gone: steps in flight fail, their desks show an error, the run says why. */
async function failInterruptedRun(orgId: string, runId: string, stale: { heartbeatBefore?: string; startedBefore?: string }): Promise<boolean> {
  let update = supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .update({ status: 'failed', current_stage: 'done', error: INTERRUPTED_MESSAGE, finished_at: new Date().toISOString() })
    .eq('id', runId)
    .eq('org_id', orgId)
    .eq('status', 'running')
  // Only while it is still as stale as we saw it: a live worker that beat in the meantime keeps its run.
  if (stale.heartbeatBefore) update = update.lte('heartbeat_at', stale.heartbeatBefore)
  if (stale.startedBefore) update = update.lte('started_at', stale.startedBefore)
  const { data, error } = await update.select('id')
  if (error) { logger.error({ orgId, runId, error }, 'Could not fail the interrupted office run'); return false }
  if (!(Array.isArray(data) ? data.length > 0 : Boolean(data))) return false

  const { data: inFlight } = await supabaseAdmin
    .from(TABLES.office_run_steps)
    .select('id,desk_code')
    .eq('org_id', orgId)
    .eq('run_id', runId)
    .eq('status', 'RUNNING')
  for (const step of (inFlight as Row[] | null) || []) {
    await supabaseAdmin
      .from(TABLES.office_run_steps)
      .update({ status: 'FAILED', error: 'Interrupted: the worker stopped before this step finished.', completed_at: new Date().toISOString() })
      .eq('id', String(step.id))
    if (step.desk_code) {
      await supabaseAdmin.from(TABLES.virtual_office_desks).update({ status: 'ERROR' }).eq('org_id', orgId).eq('desk_code', String(step.desk_code))
    }
  }
  await recordEvent(orgId, { runId, event: 'run_failed', message: INTERRUPTED_MESSAGE.slice(0, 500), payload: { graph: true, interrupted: true } })
  await tryAutoResume(orgId, runId)
  return true
}

/**
 * A restart should not end a run whose interrupted step only thinks. Such a run is put back in the queue,
 * a few times at most. A step that reaches an outside app is never run again without a person confirming.
 */
async function tryAutoResume(orgId: string, runId: string): Promise<boolean> {
  if (officeRunDispatch() !== 'queued') return false
  try {
    const { count } = await supabaseAdmin
      .from(TABLES.virtual_office_desk_events)
      .select('id', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('run_id', runId)
      .eq('event', 'run_resumed')
    if ((count ?? 0) >= AUTO_RESUME_MAX) return false
    await resumeInterruptedOfficeRun(orgId, null, runId, { automatic: true })
    return true
  } catch (error) {
    // Needs a person (an outside step) or cannot be resumed: the run stays failed and says why.
    logger.info({ orgId, runId, reason: error instanceof Error ? error.message : 'unknown' }, 'Interrupted office run left for a person to resume')
    return false
  }
}

export interface SweepResult { republished: number; gaveUp: number; interrupted: number }

/** Recover runs a crash or a lost queue job left behind. Safe to run on every worker, any number of times. */
export async function sweepOfficeRuns(now = new Date()): Promise<SweepResult> {
  const result: SweepResult = { republished: 0, gaveUp: 0, interrupted: 0 }

  // 1. Queued but never picked up: publish again, and stop trying after a few attempts.
  const queuedCutoff = new Date(now.getTime() - QUEUED_STALE_MS).toISOString()
  const { data: queued } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .select('id,org_id,attempts')
    .eq('status', 'queued')
    .lte('heartbeat_at', queuedCutoff)
    .limit(SWEEP_BATCH)
  for (const row of (queued as Row[] | null) || []) {
    const orgId = String(row.org_id)
    const runId = String(row.id)
    const attempts = Number(row.attempts ?? 0)
    if (attempts + 1 >= OFFICE_RUN_MAX_ATTEMPTS) {
      const { data: gaveUp } = await supabaseAdmin
        .from(TABLES.virtual_office_runs)
        .update({ status: 'failed', current_stage: 'done', error: 'No worker picked this run up after several tries. Nothing ran. Start it again.', finished_at: now.toISOString() })
        .eq('id', runId).eq('org_id', orgId).eq('status', 'queued').select('id')
      if (Array.isArray(gaveUp) ? gaveUp.length > 0 : Boolean(gaveUp)) {
        result.gaveUp += 1
        await recordEvent(orgId, { runId, event: 'run_failed', message: 'No worker picked this run up after several tries. Nothing ran.', payload: { graph: true } })
      }
      continue
    }
    // Count the attempt first, so two sweeps do not both republish the same run in the same window.
    const { data: bumped } = await supabaseAdmin
      .from(TABLES.virtual_office_runs)
      .update({ attempts: attempts + 1, heartbeat_at: now.toISOString() })
      .eq('id', runId).eq('org_id', orgId).eq('status', 'queued').lte('heartbeat_at', queuedCutoff).select('id')
    if (!(Array.isArray(bumped) ? bumped.length > 0 : Boolean(bumped))) continue
    await publishOfficeRun(orgId, runId)
    result.republished += 1
  }

  // 2. Running but the worker stopped beating: end it honestly.
  const runningCutoff = new Date(now.getTime() - RUNNING_STALE_MS).toISOString()
  const { data: stale } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .select('id,org_id,heartbeat_at')
    .eq('status', 'running')
    .lte('heartbeat_at', runningCutoff)
    .limit(SWEEP_BATCH)
  for (const row of (stale as Row[] | null) || []) {
    if (!row.heartbeat_at) continue // never beat: handled by the longer allowance below
    if (await failInterruptedRun(String(row.org_id), String(row.id), { heartbeatBefore: runningCutoff })) result.interrupted += 1
  }

  // 3. Runs started before heartbeats existed never beat at all: they get a longer allowance.
  const legacyCutoff = new Date(now.getTime() - LEGACY_RUNNING_STALE_MS).toISOString()
  const { data: legacy } = await supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .select('id,org_id,heartbeat_at')
    .eq('status', 'running')
    .lte('started_at', legacyCutoff)
    .limit(SWEEP_BATCH)
  for (const row of (legacy as Row[] | null) || []) {
    if (row.heartbeat_at) continue
    if (await failInterruptedRun(String(row.org_id), String(row.id), { startedBefore: legacyCutoff })) result.interrupted += 1
  }

  if (result.republished || result.gaveUp || result.interrupted) logger.warn(result, 'Office run recovery sweep acted')
  return result
}

export async function startOfficeRunWorker(): Promise<void> {
  await createWorker(OFFICE_RUN_QUEUE, handleOfficeRunJob, { concurrency: 5 })
  logger.info({ queue: OFFICE_RUN_QUEUE, concurrency: 5 }, 'Office run worker started')
}

let sweepTimer: ReturnType<typeof setInterval> | null = null

export function startOfficeRunSweep(): void {
  if (sweepTimer) return
  const tick = () => {
    sweepOfficeRuns().catch(error => logger.error({ error }, 'Office run recovery sweep failed'))
    sweepOfficeApprovalAlerts().catch(error => logger.error({ error }, 'Office approval alerts failed'))
  }
  tick()
  sweepTimer = setInterval(tick, SWEEP_INTERVAL_MS)
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref()
}

export function stopOfficeRunSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer)
  sweepTimer = null
}
