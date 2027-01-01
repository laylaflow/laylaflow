import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { incrementCounter } from '@/lib/metrics'
import type { WorkflowDefinition } from '@/lib/types'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { startExecution } from './execution-engine'

export const WORKFLOW_TRIGGER_PAGE_SIZE = 500
export const WORKFLOW_TRIGGER_LEASE_SECONDS = 120

export type WorkflowTriggerEventType = 'whatsapp' | 'execution.error'
export interface WorkflowTriggerEventInput {
  eventType: WorkflowTriggerEventType
  sourceEventId: string
  orgId: string
  payload: Record<string, unknown>
}

export function hasWhatsappTriggerFor(definition: unknown, phoneNumberId: string): boolean {
  const nodes = (definition as { nodes?: unknown } | null)?.nodes
  return Array.isArray(nodes) && Boolean(phoneNumberId) && nodes.some(node => {
    if (!node || typeof node !== 'object') return false
    const value = node as { type?: unknown; data?: unknown }
    const data = value.data && typeof value.data === 'object' ? value.data as Record<string, unknown> : {}
    return value.type === 'whatsapp_trigger' && data.enabled !== false && String(data.phoneNumberId ?? '').trim() === phoneNumberId
  })
}

export function hasErrorTrigger(definition: unknown): boolean {
  const nodes = (definition as { nodes?: unknown } | null)?.nodes
  return Array.isArray(nodes) && nodes.some(node => {
    if (!node || typeof node !== 'object') return false
    const value = node as { type?: unknown; data?: unknown }
    const data = value.data && typeof value.data === 'object' ? value.data as Record<string, unknown> : {}
    return value.type === 'error_trigger' && data.enabled !== false
  })
}

export async function persistWorkflowTriggerEvent(input: WorkflowTriggerEventInput): Promise<string> {
  const sourceEventId = input.sourceEventId.trim()
  if (!sourceEventId || sourceEventId.length > 200) throw new Error('A valid source event id is required for durable trigger delivery')
  const { error } = await supabaseAdmin.from('workflow_trigger_events').upsert({
    event_type: input.eventType,
    source_event_id: sourceEventId,
    org_id: input.orgId,
    payload: input.payload,
  }, { onConflict: 'event_type,source_event_id', ignoreDuplicates: true })
  if (error) throw new Error(`Could not persist workflow trigger event: ${error.message}`)
  const { data, error: readError } = await supabaseAdmin.from('workflow_trigger_events')
    .select('id').eq('event_type', input.eventType).eq('source_event_id', sourceEventId).single()
  if (readError || !data?.id) throw new Error(`Could not verify persisted workflow trigger event: ${readError?.message ?? 'event row missing'}`)
  logger.info({ correlationId: `${input.eventType}:${sourceEventId}`, eventType: input.eventType, orgId: input.orgId }, 'Workflow trigger event persisted')
  incrementCounter('laylaflow_workflow_trigger_events_persisted_total', 1, { event_type: input.eventType })
  return String(data.id)
}

interface EventRow extends Record<string, unknown> {
  id: string
  event_type: WorkflowTriggerEventType
  source_event_id: string
  org_id: string
  payload: Record<string, unknown>
  discovery_cursor: string | null
  discovery_lease_token: string
}
export interface DeliveryRow extends Record<string, unknown> {
  id: string
  trigger_event_id: string
  org_id: string
  workflow_id: string
  project_id: string
  workflow_version: number
  workflow_definition: WorkflowDefinition
  attempt_count: number
  lease_token: string
  trigger_event: { event_type: WorkflowTriggerEventType; source_event_id: string; payload: Record<string, unknown> } | null
}

function matchesEvent(event: EventRow, definition: unknown): boolean {
  if (event.event_type === 'whatsapp') return hasWhatsappTriggerFor(definition, String(event.payload.phoneNumberId ?? ''))
  if (!hasErrorTrigger(definition)) return false
  return true
}

async function discoverEvent(event: EventRow): Promise<number> {
  let cursor = event.discovery_cursor || null
  let delivered = 0
  for (;;) {
    let query = supabaseAdmin.from(TABLES.workflows)
      .select('id, project_id, name, is_active, definition, published_definition, published_version, version, projects!inner(org_id)')
      .eq('is_active', true)
      .eq('projects.org_id', event.org_id)
      .order('id', { ascending: true })
      .limit(WORKFLOW_TRIGGER_PAGE_SIZE)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) throw new Error(`Workflow discovery failed: ${error.message}`)
    const rows = (data ?? []) as Array<Record<string, unknown>>
    const matched = rows.flatMap(workflow => {
      const workflowId = String(workflow.id ?? '')
      if (!workflowId || (event.event_type === 'execution.error' && workflowId === String(event.payload.failedWorkflowId ?? ''))) return []
      const definition = workflow.published_definition ?? workflow.definition
      if (!definition || !matchesEvent(event, definition)) return []
      return [{
        workflow_id: workflowId,
        project_id: String(workflow.project_id),
        workflow_version: Number(workflow.published_version ?? workflow.version ?? 1),
        workflow_definition: definition,
      }]
    })
    const nextCursor = rows.length ? String(rows[rows.length - 1].id) : cursor
    const done = rows.length < WORKFLOW_TRIGGER_PAGE_SIZE
    const { data: inserted, error: recordError } = await supabaseAdmin.rpc('record_workflow_trigger_discovery_page', {
      p_event_id: event.id,
      p_lease_token: event.discovery_lease_token,
      p_after_workflow_id: nextCursor,
      p_deliveries: matched,
      p_done: done,
    })
    if (recordError) throw new Error(`Workflow discovery page could not be persisted: ${recordError.message}`)
    if (Number(inserted) < 0) throw new Error('Workflow discovery lease was lost')
    incrementCounter('laylaflow_workflow_trigger_discovery_pages_total')
    delivered += Number(inserted) || 0
    if (done) return delivered
    if (!nextCursor || nextCursor === cursor) throw new Error('Workflow discovery cursor did not advance')
    cursor = nextCursor
  }
}

export async function processClaimedWorkflowTriggerDelivery(
  delivery: DeliveryRow,
  workerId: string,
  execute: typeof startExecution = startExecution,
): Promise<void> {
  const eventResult = await supabaseAdmin.from('workflow_trigger_events')
    .select('event_type, source_event_id, payload').eq('id', delivery.trigger_event_id).single()
  if (eventResult.error || !eventResult.data) {
    await settleDelivery(delivery, 'failed', null, { code: 'TRIGGER_EVENT_UNAVAILABLE', message: 'Trigger event could not be loaded', retryable: true })
    return
  }
  const event = eventResult.data as DeliveryRow['trigger_event']
  if (!event) return
  const triggerData = event.event_type === 'whatsapp' ? event.payload.triggerData as Record<string, unknown> : event.payload.triggerData as Record<string, unknown>
  if (!triggerData || typeof triggerData !== 'object' || Array.isArray(triggerData)) {
    await settleDelivery(delivery, 'failed', null, { code: 'TRIGGER_DATA_INVALID', message: 'Persisted trigger data is invalid', retryable: false })
    return
  }
  try {
    const executionId = await execute({
      workflowId: delivery.workflow_id,
      projectId: delivery.project_id,
      triggeredBy: event.event_type === 'whatsapp' ? 'whatsapp' : 'error',
      triggerData,
      workflowDefinition: delivery.workflow_definition,
      workflowVersion: delivery.workflow_version,
      background: true,
      requireActive: true,
      // Stable over worker retries and operator replay. startExecution's unique
      // trigger idempotency ledger prevents a duplicate workflow side effect.
      triggerIdempotencyKey: `workflow-trigger:${delivery.trigger_event_id}:${delivery.workflow_id}`,
    })
    await settleDelivery(delivery, 'delivered', executionId, null)
    logger.info({ correlationId: `${event.event_type}:${event.source_event_id}`, deliveryId: delivery.id, workflowId: delivery.workflow_id, executionId, workerId }, 'Workflow trigger delivery accepted')
  } catch (error) {
    const failure = {
      code: error instanceof Error && 'code' in error ? String((error as Error & { code?: unknown }).code) : 'EXECUTION_START_FAILED',
      message: sanitizeErrorMessage(error instanceof Error ? error.message : 'Workflow start failed').slice(0, 500),
      retryable: !(error instanceof Error && error.name === 'IdempotencyConflictError'),
      name: error instanceof Error ? error.name : 'Error',
    }
    await settleDelivery(delivery, 'failed', null, failure)
    logger.warn({ correlationId: `${event.event_type}:${event.source_event_id}`, deliveryId: delivery.id, workflowId: delivery.workflow_id, workerId, failure }, 'Workflow trigger delivery attempt failed')
  }
}

async function settleDelivery(delivery: DeliveryRow, outcome: 'delivered' | 'failed', executionId: string | null, failure: Record<string, unknown> | null): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('settle_workflow_trigger_delivery', {
    p_delivery_id: delivery.id,
    p_lease_token: delivery.lease_token,
    p_outcome: outcome,
    p_execution_id: executionId,
    p_failure: failure,
  })
  if (error) {
    logger.error({ deliveryId: delivery.id, error }, 'Workflow trigger delivery settlement failed')
    return
  }
  const verdict = Array.isArray(data) ? data[0] : data
  if (typeof verdict === 'string') incrementCounter('laylaflow_workflow_trigger_delivery_attempts_total', 1, { outcome: verdict })
  if (verdict === 'stale_worker') logger.warn({ deliveryId: delivery.id }, 'Stale workflow trigger worker lost its lease')
}

let sweepTimer: ReturnType<typeof setInterval> | null = null
let sweeping = false
let lastErrorRecoveryAt = 0
async function recoverRecentErrorTriggerEvents(): Promise<void> {
  if (Date.now() - lastErrorRecoveryAt < 60_000) return
  lastErrorRecoveryAt = Date.now()
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  let cursor = ''
  for (;;) {
    let query = supabaseAdmin.from(TABLES.executions)
      .select('id, workflow_id, project_id, current_node_id, error, finished_at, triggered_by, projects!executions_project_id_fkey!inner(org_id)')
      .in('status', ['failed', 'timeout']).neq('triggered_by', 'error').gte('finished_at', cutoff)
      .order('id', { ascending: true }).limit(WORKFLOW_TRIGGER_PAGE_SIZE)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) throw error
    const rows = (data ?? []) as Array<Record<string, unknown>>
    for (const row of rows) {
      const project = row.projects as { org_id?: unknown } | Array<{ org_id?: unknown }> | null
      const orgId = Array.isArray(project) ? project[0]?.org_id : project?.org_id
      if (typeof orgId !== 'string' || !orgId || !row.id) continue
      const rawError = row.error && typeof row.error === 'object' ? (row.error as Record<string, unknown>).message : row.error
      try {
        await persistWorkflowTriggerEvent({
          eventType: 'execution.error',
          sourceEventId: String(row.id),
          orgId,
          payload: {
            failedWorkflowId: String(row.workflow_id ?? ''),
            triggerData: {
              failedWorkflowId: String(row.workflow_id ?? ''),
              failedExecutionId: String(row.id),
              failedNodeId: typeof row.current_node_id === 'string' ? row.current_node_id : undefined,
              error: { message: sanitizeErrorMessage(typeof rawError === 'string' ? rawError : 'Execution failed') },
              timestamp: typeof row.finished_at === 'string' ? row.finished_at : undefined,
            },
          },
        })
      } catch (cause) {
        logger.error({ executionId: row.id, cause }, 'Failed to recover persisted native error-trigger event')
      }
    }
    if (rows.length < WORKFLOW_TRIGGER_PAGE_SIZE) break
    cursor = String(rows[rows.length - 1].id)
  }
}

export async function sweepWorkflowTriggerDeliveries(): Promise<{ discovered: number; claimed: number }> {
  if (sweeping) return { discovered: 0, claimed: 0 }
  sweeping = true
  const workerId = `trigger-delivery-${crypto.randomUUID()}`
  let discovered = 0
  try {
    try { await recoverRecentErrorTriggerEvents() } catch (error) {
      logger.error({ error }, 'Native error-trigger recovery scan failed')
    }
    const { data: events, error: eventError } = await supabaseAdmin.rpc('claim_workflow_trigger_events', { p_limit: 10 })
    if (eventError) throw eventError
    for (const event of (events ?? []) as EventRow[]) {
      try {
        discovered += await discoverEvent(event)
      } catch (error) {
        incrementCounter('laylaflow_workflow_trigger_discovery_failures_total')
        await supabaseAdmin.rpc('fail_workflow_trigger_discovery', {
          p_event_id: event.id,
          p_lease_token: event.discovery_lease_token,
          p_failure: { code: 'WORKFLOW_DISCOVERY_FAILED', message: sanitizeErrorMessage(error instanceof Error ? error.message : 'Discovery failed').slice(0, 500), retryable: true },
        })
        logger.error({ correlationId: `${event.event_type}:${event.source_event_id}`, eventId: event.id, error }, 'Workflow trigger discovery failed')
      }
    }
    const { data: claimed, error: claimError } = await supabaseAdmin.rpc('claim_workflow_trigger_deliveries', {
      p_worker_id: workerId, p_limit: 50, p_lease_seconds: WORKFLOW_TRIGGER_LEASE_SECONDS,
    })
    if (claimError) throw claimError
    const rows = (claimed ?? []) as DeliveryRow[]
    await Promise.all(rows.map(delivery => processClaimedWorkflowTriggerDelivery(delivery, workerId)))
    return { discovered, claimed: rows.length }
  } catch (error) {
    logger.error({ workerId, error }, 'Workflow trigger delivery sweep failed')
    return { discovered, claimed: 0 }
  } finally {
    sweeping = false
  }
}

export function startWorkflowTriggerDeliveryWorker(): void {
  if (sweepTimer) return
  void sweepWorkflowTriggerDeliveries()
  sweepTimer = setInterval(() => void sweepWorkflowTriggerDeliveries(), 5_000)
  sweepTimer.unref?.()
  logger.info({ intervalMs: 5_000 }, 'Workflow trigger delivery worker started')
}
export function stopWorkflowTriggerDeliveryWorker(): void {
  if (!sweepTimer) return
  clearInterval(sweepTimer)
  sweepTimer = null
}

