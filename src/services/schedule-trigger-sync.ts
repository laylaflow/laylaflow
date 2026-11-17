// Schedule trigger sync — bridges the canvas `schedule_trigger` node and the
// pre-existing `workflow_schedules` table (migrations 0027/0028/0031).
//
// Design constraints:
// - Purely additive: nothing here modifies existing scheduler behavior. The
//   execution worker (claim_due_schedules RPC) keeps consuming the same table.
// - Schedules can also be managed through the REST API for workflows without
//   a schedule_trigger node; a missing node must therefore be a strict no-op
//   (never disables REST-managed schedules).
// - Select-then-write (instead of PostgREST upsert) keeps schedule ids stable
//   across re-validations and stays compatible with the in-memory supabase
//   fixture used by the test suite.
import crypto from 'node:crypto'

import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateCron, nextCronOccurrence } from './cron'

export interface ScheduleTriggerSyncResult {
  /** True when a workflow_schedules row was created or updated. */
  synced: boolean
  scheduleId?: string
  warnings: string[]
}

export interface ExtractedScheduleTriggerNode {
  nodeId: string
  cron: string
  timezone: string
  enabled: boolean
}

/**
 * Find the first `schedule_trigger` node in a workflow definition and
 * normalize its data. Returns null when the definition has none.
 */
export function extractScheduleTriggerNode(definition: unknown): ExtractedScheduleTriggerNode | null {
  if (!definition || typeof definition !== 'object') return null
  const nodes = (definition as { nodes?: unknown }).nodes
  if (!Array.isArray(nodes)) return null
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const typed = node as { id?: unknown; type?: unknown; data?: unknown }
    if (typed.type !== 'schedule_trigger') continue
    const data = (typed.data && typeof typed.data === 'object')
      ? typed.data as Record<string, unknown>
      : {}
    return {
      nodeId: String(typed.id || ''),
      cron: typeof data.cron === 'string' ? data.cron.trim() : '',
      timezone: typeof data.timezone === 'string' && data.timezone.trim() ? data.timezone.trim() : 'UTC',
      enabled: data.enabled !== false,
    }
  }
  return null
}

/**
 * Sync the `schedule_trigger` node config of a persisted workflow definition
 * into `workflow_schedules`. Validation warnings are returned instead of
 * throwing so an unconfigured node never blocks workflow validation.
 */
export async function syncScheduleTriggerForWorkflow(params: {
  workflowId: string
  orgId: string
  definition: unknown
  userId?: string | null
}): Promise<ScheduleTriggerSyncResult> {
  const warnings: string[] = []
  const node = extractScheduleTriggerNode(params.definition)

  // No schedule_trigger node: do not touch workflow_schedules at all.
  if (!node) return { synced: false, warnings }

  if (!node.cron) {
    warnings.push('Schedule trigger node has no cron expression; schedule not provisioned.')
    return { synced: false, warnings }
  }
  if (!validateCron(node.cron)) {
    warnings.push(`Schedule trigger cron "${node.cron}" is invalid (5-field cron expected); schedule not provisioned.`)
    return { synced: false, warnings }
  }

  let nextRunAt: string | null = null
  if (node.enabled) {
    try {
      nextRunAt = nextCronOccurrence(node.cron, node.timezone).toISOString()
    } catch {
      warnings.push(`Schedule trigger timezone "${node.timezone}" is invalid; schedule not provisioned.`)
      return { synced: false, warnings }
    }
  }

  const payload = {
    cron: node.cron,
    timezone: node.timezone,
    enabled: node.enabled,
    next_run_at: nextRunAt,
    updated_at: new Date().toISOString(),
  }

  const { data: existing } = await supabaseAdmin
    .from(TABLES.workflow_schedules)
    .select('id')
    .eq('workflow_id', params.workflowId)
    .maybeSingle()

  if (existing && typeof existing === 'object' && existing.id) {
    const scheduleId = String(existing.id)
    const { error } = await supabaseAdmin
      .from(TABLES.workflow_schedules)
      .update(payload)
      .eq('id', scheduleId)
    if (error) {
      logger.error({ error, workflowId: params.workflowId, scheduleId }, 'Failed to sync schedule trigger node')
      warnings.push('Failed to update the schedule derived from the schedule trigger node.')
      return { synced: false, warnings }
    }
    return { synced: true, scheduleId, warnings }
  }

  const scheduleId = `sch-${crypto.randomUUID()}`
  const { error } = await supabaseAdmin
    .from(TABLES.workflow_schedules)
    .insert({
      id: scheduleId,
      workflow_id: params.workflowId,
      org_id: params.orgId,
      cron: node.cron,
      timezone: node.timezone,
      enabled: node.enabled,
      next_run_at: nextRunAt,
      created_by: params.userId || null,
    })
  if (error) {
    logger.error({ error, workflowId: params.workflowId }, 'Failed to create schedule from schedule trigger node')
    warnings.push('Failed to create the schedule derived from the schedule trigger node.')
    return { synced: false, warnings }
  }
  return { synced: true, scheduleId, warnings }
}
