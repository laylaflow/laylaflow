// Office Schedule triggers: keeps office_schedule_state in step with the
// trigger_schedule nodes in the graph, then fires the ones that are due.
// Called by the execution worker every 30s. Several workers can run it at
// once: claim_due_office_schedules() hands each due node to exactly one.
// A time the worker missed (deploy, outage) is not replayed in a burst: the
// node fires once and then moves on to its next future occurrence.

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { nextCronOccurrence, validateCron } from '@/services/cron'
import { OfficeRunError } from './office-runs'
import { executeOfficeGraphRun } from './office-node-engine'

type Row = Record<string, unknown>

/** Next occurrence after `from`, or null when the expression or zone is unusable. */
export function planNextRun(cron: string, timezone: string, from: Date = new Date()): Date | null {
  if (!validateCron(cron)) return null
  try {
    return nextCronOccurrence(cron, timezone || 'UTC', from)
  } catch {
    return null
  }
}

/** Create, update or park a state row for every schedule node. */
export async function syncOfficeSchedules(): Promise<void> {
  const { data: nodes, error } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('id,org_id,config')
    .eq('type', 'trigger_schedule')
  if (error) throw error
  const { data: states, error: stateError } = await supabaseAdmin
    .from(TABLES.office_schedule_state)
    .select('node_id,cron,timezone,next_run_at')
  if (stateError) throw stateError
  const byNode = new Map(((states as Row[] | null) || []).map(row => [String(row.node_id), row]))

  for (const node of (nodes as Row[] | null) || []) {
    const config = (node.config && typeof node.config === 'object' ? node.config : {}) as Row
    const cron = String(config.cron || '').trim()
    const timezone = String(config.timezone || 'UTC').trim() || 'UTC'
    const existing = byNode.get(String(node.id))
    if (existing && existing.cron === cron && existing.timezone === timezone) continue
    const next = planNextRun(cron, timezone)
    const { error: upsertError } = await supabaseAdmin
      .from(TABLES.office_schedule_state)
      .upsert({
        node_id: String(node.id),
        org_id: String(node.org_id),
        cron,
        timezone,
        // An unusable expression parks the node (never due) instead of firing.
        next_run_at: next ? next.toISOString() : null,
        claimed_at: null,
        claim_token: null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'node_id' })
    if (upsertError) logger.error({ nodeId: node.id, error: upsertError }, 'Office schedule sync failed')
  }
}

/** Fire every due schedule node once and move each to its next occurrence. */
export async function runDueOfficeSchedules(): Promise<void> {
  try {
    await syncOfficeSchedules()
  } catch (error) {
    logger.error({ error }, 'Office schedule sync failed')
    return
  }
  const { data, error } = await supabaseAdmin.rpc('claim_due_office_schedules', { p_limit: 25 })
  if (error) { logger.error({ error }, 'Office schedule claim failed'); return }

  for (const claim of (data as Row[] | null) || []) {
    const nodeId = String(claim.node_id)
    const orgId = String(claim.org_id)
    const cron = String(claim.cron)
    const timezone = String(claim.timezone || 'UTC')
    const scheduledFor = String(claim.scheduled_for || new Date().toISOString())
    const claimToken = String(claim.claim_token || '')
    try {
      await executeOfficeGraphRun(orgId, null, {
        subject: `Scheduled run (${cron})`,
        triggerKind: 'schedule',
        workflowName: 'Office schedule',
        triggerNodeId: nodeId,
        payload: { scheduledFor, firedAt: new Date().toISOString(), cron, timezone },
      })
    } catch (runError) {
      // Paused office, run cap or open desks: skip this occurrence, keep the timer going.
      if (runError instanceof OfficeRunError) {
        logger.warn({ nodeId, orgId, code: runError.code }, `Office schedule skipped: ${runError.message}`)
      } else {
        logger.error({ nodeId, orgId, error: runError }, 'Office schedule run failed')
      }
    }
    const now = new Date()
    const next = planNextRun(cron, timezone, now)
    const { error: advanceError } = await supabaseAdmin
      .from(TABLES.office_schedule_state)
      .update({
        last_run_at: now.toISOString(),
        next_run_at: next ? next.toISOString() : null,
        claimed_at: null,
        claim_token: null,
        updated_at: now.toISOString(),
      })
      .eq('node_id', nodeId)
      .eq('claim_token', claimToken)
    if (advanceError) logger.error({ nodeId, error: advanceError }, 'Office schedule advance failed')
  }
}
