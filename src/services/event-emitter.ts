/**
 * Platform event emitter — the write side of native webhook subscriptions.
 *
 * `emitPlatformEvent` finds every active subscription of the org that
 * subscribed to the event type, records one durable delivery row per
 * subscription (unique on subscription+event, so emitters and the
 * reconciliation sweep can both insert without duplicates) and enqueues a
 * delivery job per new row.
 *
 * Emission is strictly fire-and-forget: a failing emitter must never break
 * the workflow run, the publish or the credential rotation that produced the
 * event. Errors are reported, never thrown, to the callers that `void` these
 * functions.
 *
 * Payload discipline: envelopes carry identifiers, statuses and bounded
 * messages only — never trigger data, node payloads or credential material.
 */

import logger from '@/lib/logger'
import { reportError } from '@/lib/error-reporter'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { safeSingle } from '@/lib/api-handler'
import { buildEventEnvelope, type EventEnvelope, type EventType } from './event-catalog'
import { decodeSensitiveField } from './data-encryption'
import { enqueueDelivery } from './event-subscription-service'

const MAX_EVENT_ERROR_LENGTH = 500

/** Deliver one envelope to every matching active subscription of the org. */
async function deliverEventToSubscriptions(orgId: string, envelope: EventEnvelope): Promise<void> {
  const { data: subscriptions, error } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .select('id, event_types')
    .eq('org_id', orgId)
    .eq('status', 'active')

  if (error) {
    logger.error({ error, orgId, eventType: envelope.type }, 'Could not load event subscriptions for emission')
    return
  }

  const matching = (subscriptions ?? []).filter((subscription) =>
    Array.isArray(subscription.event_types) && (subscription.event_types as string[]).includes(envelope.type),
  )
  if (matching.length === 0) return

  const rows = matching.map(subscription => ({
    subscription_id: String(subscription.id),
    org_id: orgId,
    event_type: envelope.type,
    event_id: envelope.id,
    payload: envelope,
  }))

  // (subscription_id, event_id) is unique: a duplicate emission (inline hook
  // + reconciliation sweep) is silently ignored and only genuinely new
  // delivery rows are enqueued.
  const { data: inserted, error: insertError } = await supabaseAdmin
    .from(TABLES.event_deliveries)
    // upsert with ignoreDuplicates compiles to ON CONFLICT (subscription_id,
    // event_id) DO NOTHING: duplicate emissions collapse, and only genuinely
    // new delivery rows come back for enqueueing.
    .upsert(rows, { onConflict: 'subscription_id,event_id', ignoreDuplicates: true })
    .select('id')

  if (insertError) {
    logger.error({ error: insertError, orgId, eventType: envelope.type }, 'Could not record event deliveries')
    return
  }

  for (const row of inserted ?? []) {
    await enqueueDelivery(String((row as Record<string, unknown>).id))
  }
}

export interface EmitPlatformEventParams {
  orgId: string
  type: EventType
  eventId: string
  data: Record<string, unknown>
}

/** Emit one event. Never throws. */
export async function emitPlatformEvent(params: EmitPlatformEventParams): Promise<void> {
  try {
    const envelope = buildEventEnvelope({
      eventId: params.eventId,
      type: params.type,
      orgId: params.orgId,
      data: params.data,
    })
    await deliverEventToSubscriptions(params.orgId, envelope)
  } catch (error) {
    reportError(error instanceof Error ? error : new Error(String(error)), {
      service: 'event-emitter',
      executionId: typeof params.data.executionId === 'string' ? params.data.executionId : undefined,
      workflowId: typeof params.data.workflowId === 'string' ? params.data.workflowId : undefined,
    })
  }
}

// ── Execution terminal events ────────────────────────────────────────────────

export interface ExecutionTerminalEventInput {
  executionId: string
  /** Optional: passing the org/project (available in the engine) skips a join. */
  orgId?: string
  projectId?: string
  /** Optional: the authoritative status is re-read from the executions row. */
  status?: string
  errorMessage?: string
}

interface ExecutionEventContext {
  orgId: string
  projectId: string
  workflowId: string
  workflowName: string
  status: string
  durationMs: number | null
  finishedAt: string | null
  errorMessage: string | null
}

async function loadExecutionEventContext(
  executionId: string,
  knownOrgId?: string,
): Promise<ExecutionEventContext | null> {
  const { data } = await safeSingle(
    supabaseAdmin
      .from(TABLES.executions)
      .select('id, project_id, workflow_id, status, duration_ms, finished_at, error, workflows(name), projects!executions_project_id_fkey(org_id)')
      .eq('id', executionId),
  )
  if (!data) return null

  const row = data as Record<string, unknown>
  const orgId = knownOrgId
    ?? ((row.projects as Record<string, unknown> | null)?.org_id as string | undefined)
    ?? null
  if (!orgId) return null

  // executions.error is sealed at rest (encodeSensitiveField); decode before
  // use. A decode failure must not break emission — a bounded generic message
  // still tells the subscriber the run failed.
  let decodedError: unknown
  try {
    decodedError = decodeSensitiveField('executions', 'error', row.error)
  } catch {
    decodedError = null
  }
  let errorMessage: string | null = null
  if (decodedError && typeof decodedError === 'object' && !Array.isArray(decodedError)) {
    const errorObj = decodedError as Record<string, unknown>
    if (typeof errorObj.message === 'string') errorMessage = errorObj.message
  } else if (typeof decodedError === 'string' && decodedError.trim()) {
    errorMessage = decodedError
  }

  return {
    orgId: String(orgId),
    projectId: String(row.project_id ?? ''),
    workflowId: String(row.workflow_id ?? ''),
    workflowName: String((row.workflows as Record<string, unknown> | null)?.name ?? row.workflow_id ?? ''),
    status: String(row.status ?? ''),
    durationMs: typeof row.duration_ms === 'number' ? row.duration_ms : null,
    finishedAt: typeof row.finished_at === 'string' ? row.finished_at : null,
    errorMessage: errorMessage ? errorMessage.slice(0, MAX_EVENT_ERROR_LENGTH) : null,
  }
}

/**
 * Emit execution.completed / execution.failed for a terminal execution.
 * Safe to call more than once for the same execution+status: the event id is
 * `exec:<id>:<status>` and duplicates collapse on insert.
 */
export async function emitExecutionTerminalEvent(input: ExecutionTerminalEventInput): Promise<void> {
  try {
    const context = await loadExecutionEventContext(input.executionId, input.orgId)
    if (!context) return
    // The emitter reads the authoritative status from the row; the inline
    // hooks pass their status only as a cross-check (and for the worker-side
    // path, which fails before re-reading would be reliable).
    const status = context.status || input.status || 'failed'
    const completed = status === 'completed'
    if (!completed && !['failed', 'timeout', 'cancelled'].includes(status)) return

    if (status === 'failed' || status === 'timeout') {
      // Send the failure alert immediately after the terminal state is
      // persisted; the worker's periodic sweep remains the recovery backstop.
      void import('./failure-alert-sweep')
        .then(({ sweepFailedExecutions }) => sweepFailedExecutions(input.executionId))
        .catch(error => reportError(error instanceof Error ? error : new Error(String(error)), { service: 'event-emitter:failure-alert', executionId: input.executionId }))
      if (context.orgId) {
        // Persist native error-trigger work independently from the optional
        // platform event subscriber fan-out below.
        try {
          const { dispatchErrorTriggers } = await import('./error-trigger-dispatch')
          await dispatchErrorTriggers({
            orgId: context.orgId,
            failedExecutionId: input.executionId,
            failedWorkflowId: context.workflowId,
            failedWorkflowName: context.workflowName,
            errorMessage: sanitizeErrorMessage(context.errorMessage ?? 'Execution failed'),
            failedAt: context.finishedAt,
          })
        } catch (error) {
          reportError(error instanceof Error ? error : new Error(String(error)), { service: 'event-emitter:error-trigger', executionId: input.executionId })
        }
      }
    }
    await emitPlatformEvent({
      orgId: context.orgId,
      type: completed ? 'execution.completed' : 'execution.failed',
      eventId: `exec:${input.executionId}:${status}`,
      data: {
        executionId: input.executionId,
        workflowId: context.workflowId,
        workflowName: context.workflowName,
        projectId: input.projectId ?? context.projectId,
        status,
        durationMs: context.durationMs,
        finishedAt: context.finishedAt,
        ...(completed ? {} : { errorMessage: sanitizeErrorMessage(context.errorMessage ?? 'Execution failed') }),
      },
    })
  } catch (error) {
    reportError(error instanceof Error ? error : new Error(String(error)), {
      service: 'event-emitter:execution',
      executionId: input.executionId,
    })
  }
}

// ── Workflow publish ─────────────────────────────────────────────────────────

export async function emitWorkflowPublished(params: {
  orgId: string
  projectId: string
  workflowId: string
  workflowName: string
  publishedBy: string
  /** The draft revision number that was promoted (null = pre-model row). */
  publishedVersion?: number | null
}): Promise<void> {
  // Optional: save the published workflow to the organization's GitHub repository. Not awaited, never throws.
  void import('./git-sync-on-publish').then(m => m.syncPublishedWorkflowToGit({ orgId: params.orgId, workflowId: params.workflowId, publishedBy: params.publishedBy })).catch(() => undefined)
  await emitPlatformEvent({
    orgId: params.orgId,
    type: 'workflow.published',
    eventId: `wfpub:${params.workflowId}:${Date.now()}`,
    data: {
      workflowId: params.workflowId,
      workflowName: params.workflowName,
      projectId: params.projectId,
      publishedBy: params.publishedBy,
      ...(params.publishedVersion != null ? { publishedVersion: params.publishedVersion } : {}),
    },
  })
}

// ── Credential rotation ──────────────────────────────────────────────────────

export async function emitCredentialRotated(params: {
  orgId: string
  projectId: string
  credentialId: string
  integrationId: string
}): Promise<void> {
  await emitPlatformEvent({
    orgId: params.orgId,
    type: 'credential.rotated',
    eventId: `credrot:${params.credentialId}:${Date.now()}`,
    data: {
      credentialId: params.credentialId,
      integrationId: params.integrationId,
      projectId: params.projectId,
      rotatedAt: new Date().toISOString(),
    },
  })
}
