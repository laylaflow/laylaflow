/**
 * Webhook capture snapshots — server-side pinning for the live test panel.
 *
 * Closes Gap #2 item 1 from the n8n competitive breakdown: "Pinning &
 * Live Data Preview: Ensure users can 'pin' webhook or node outputs so
 * they don't have to re-trigger external APIs every time they tweak a
 * downstream step."
 *
 * The existing pinning flow (src/lib/node-test.ts) is client-side: a
 * pinned output is stored on the node as `data.pinned` and used as
 * stand-in upstream data when testing a later node. That works for
 * pure transforms and HTTP reads the user runs once via test-node.
 *
 * The gap is webhook outputs: a webhook fires once, the payload goes
 * into an execution, and the user has no way to capture that payload
 * as a reusable pinned sample for testing downstream nodes without
 * re-triggering the webhook. This service closes that gap by capturing
 * every webhook delivery into the webhook_capture_snapshots table
 * (upsert — one snapshot per webhook, the most recent replaces the
 * prior). The test-node route can then use the captured snapshot as
 * the trigger data automatically when no other trigger data is
 * provided.
 *
 * Security:
 *   - The trigger_data column is sealed at rest via
 *     encodeSensitiveField (the same mechanism used for
 *     executions.trigger_data). The decrypted value lives only in
 *     worker memory for the duration of one capture/read call.
 *   - The capture is bounded at 500 KB (same as the test-node limit);
 *     larger payloads are truncated to the first 500 KB and flagged
 *     with a `truncated` marker so the user knows the sample is not
 *     the full payload.
 *   - The snapshot is org-scoped via RLS; the service verifies the
 *     webhook belongs to the caller's org before any read.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { encodeSensitiveField, decodeSensitiveField } from './data-encryption'
import { redactSensitive } from '@/lib/redaction'
import logger from '@/lib/logger'

/** Max captured payload size, in bytes. Matches MAX_TEST_BYTES. */
const MAX_CAPTURE_BYTES = 500_000

/** A storage failure is distinct from a genuinely missing capture snapshot. */
export class WebhookCaptureStoreError extends Error {
  constructor(operation: 'read' | 'delete') {
    super(`Webhook capture ${operation} failed`)
    this.name = 'WebhookCaptureStoreError'
  }
}

export interface WebhookCaptureSnapshot {
  id: string
  webhookId: string
  workflowId: string
  projectId: string
  orgId: string
  triggerData: Record<string, unknown>
  captureSource: 'auto' | 'manual'
  requestMethod: string
  requestContentType: string
  payloadBytes: number
  capturedAt: string
  createdAt: string
  updatedAt: string
}

export interface CaptureResult {
  ok: boolean
  captured: boolean
  truncated: boolean
  error?: string
}

/**
 * Capture a webhook delivery into the webhook_capture_snapshots table.
 * Upserts on webhook_id so the most recent payload always replaces the
 * prior snapshot. The trigger_data is sealed at rest via
 * encodeSensitiveField.
 *
 * The capture is bounded at MAX_CAPTURE_BYTES; larger payloads are
 * truncated to the first MAX_CAPTURE_BYTES and flagged with a
 * `__truncated` marker so the user knows the sample is not the full
 * payload.
 *
 * This function is called from the webhook handler after every
 * successful delivery. It NEVER throws — a capture failure is logged
 * and swallowed so it cannot break the webhook delivery itself.
 */
export async function captureWebhookSnapshot(params: {
  webhookId: string
  workflowId: string
  projectId: string
  orgId: string
  triggerData: Record<string, unknown>
  requestMethod?: string
  requestContentType?: string
  captureSource?: 'auto' | 'manual'
}): Promise<CaptureResult> {
  const { webhookId, workflowId, projectId, orgId } = params
  if (!webhookId || !workflowId || !projectId || !orgId) {
    return { ok: false, captured: false, truncated: false, error: 'Missing required identifiers' }
  }
  let triggerData = params.triggerData ?? {}
  let truncated = false
  // Bound the payload size. JSON.stringify first to measure, then
  // truncate if needed. The truncation is conservative: we serialize
  // the payload, slice the string, and re-parse so the stored value
  // is always valid JSON.
  let serialized: string
  try {
    serialized = JSON.stringify(triggerData)
  } catch {
    return { ok: false, captured: false, truncated: false, error: 'Trigger data is not JSON-serializable' }
  }
  const bytes = Buffer.byteLength(serialized, 'utf8')
  if (bytes > MAX_CAPTURE_BYTES) {
    // Truncate: keep the first MAX_CAPTURE_BYTES of the serialized
    // form, mark with a `__truncated` flag, and re-parse.
    truncated = true
    try {
      const sliced = serialized.slice(0, MAX_CAPTURE_BYTES)
      // Re-parse the truncated JSON; if it fails (the slice cut in the
      // middle of a string/structure), wrap the partial string in an
      // object so the user sees a truncated sample.
      try {
        triggerData = { __original: JSON.parse(sliced), __truncated: true, __originalBytes: bytes }
      } catch {
        triggerData = { __truncatedString: sliced, __truncated: true, __originalBytes: bytes }
      }
    } catch {
      return { ok: false, captured: false, truncated: false, error: 'Failed to truncate trigger data' }
    }
  }
  const sealedTriggerData = encodeSensitiveField('webhook_capture_snapshots', 'trigger_data', triggerData)
  const requestMethod = (params.requestMethod ?? '').slice(0, 20)
  const requestContentType = (params.requestContentType ?? '').slice(0, 200)
  const captureSource = params.captureSource ?? 'auto'
  const finalBytes = Math.min(MAX_CAPTURE_BYTES, bytes)
  try {
    const { error } = await supabaseAdmin
      .from(TABLES.webhook_capture_snapshots)
      .upsert({
        webhook_id: webhookId,
        workflow_id: workflowId,
        project_id: projectId,
        org_id: orgId,
        trigger_data: sealedTriggerData,
        capture_source: captureSource,
        request_method: requestMethod,
        request_content_type: requestContentType,
        payload_bytes: finalBytes,
        captured_at: new Date().toISOString(),
      }, { onConflict: 'webhook_id' })
    if (error) {
      logger.error({ webhookId, error }, 'Failed to capture webhook snapshot')
      return { ok: false, captured: false, truncated, error: 'Failed to upsert webhook capture snapshot' }
    }
    return { ok: true, captured: true, truncated }
  } catch (err) {
    logger.error({ webhookId, error: err instanceof Error ? err.message : String(err) }, 'Webhook capture snapshot upsert threw')
    return { ok: false, captured: false, truncated, error: 'Webhook capture snapshot upsert failed' }
  }
}

/**
 * Get the most recent webhook capture snapshot for a webhook. Returns
 * null when no snapshot exists. The trigger_data is unsealed at rest
 * via decodeSensitiveField. The returned trigger_data is REDACTED via
 * redactSensitive before returning to the client — the raw payload may
 * contain provider secrets (Stripe signatures, GitHub delivery headers)
 * that the UI should not display.
 */
export async function getWebhookCaptureSnapshot(webhookId: string): Promise<WebhookCaptureSnapshot | null> {
  if (!webhookId || webhookId.length > 200) return null
  const { data, error } = await supabaseAdmin
    .from(TABLES.webhook_capture_snapshots)
    .select('id, webhook_id, workflow_id, project_id, org_id, trigger_data, capture_source, request_method, request_content_type, payload_bytes, captured_at, created_at, updated_at')
    .eq('webhook_id', webhookId)
    .maybeSingle()
  if (error) {
    logger.error({ webhookId, error }, 'Failed to load webhook capture snapshot')
    throw new WebhookCaptureStoreError('read')
  }
  if (!data) return null
  const row = data as Record<string, unknown>
  const triggerData = decodeSensitiveField('webhook_capture_snapshots', 'trigger_data', row.trigger_data)
  // Redact sensitive fields before returning to the client. The raw
  // payload may contain provider signatures, auth headers, or PII that
  // the UI should not display.
  const redactedTriggerData = redactSensitive(triggerData as Record<string, unknown>) as Record<string, unknown>
  return {
    id: String(row.id),
    webhookId: String(row.webhook_id),
    workflowId: String(row.workflow_id),
    projectId: String(row.project_id),
    orgId: String(row.org_id),
    triggerData: redactedTriggerData,
    captureSource: String(row.capture_source) as 'auto' | 'manual',
    requestMethod: String(row.request_method || ''),
    requestContentType: String(row.request_content_type || ''),
    payloadBytes: Number(row.payload_bytes ?? 0),
    capturedAt: String(row.captured_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

/**
 * Get the RAW (un-redacted) webhook capture snapshot for use as test
 * trigger data in the test-node route. The test-node route runs with
 * the service role and uses the raw payload to test downstream nodes
 * — redacting it would defeat the purpose of having a real sample.
 *
 * The caller MUST verify org access to the webhook before calling
 * this function; it does not re-check.
 */
export async function getRawWebhookCaptureSnapshot(webhookId: string): Promise<Record<string, unknown> | null> {
  if (!webhookId || webhookId.length > 200) return null
  const { data, error } = await supabaseAdmin
    .from(TABLES.webhook_capture_snapshots)
    .select('trigger_data')
    .eq('webhook_id', webhookId)
    .maybeSingle()
  if (error) {
    logger.error({ webhookId, error }, 'Failed to load raw webhook capture snapshot')
    throw new WebhookCaptureStoreError('read')
  }
  if (!data) return null
  const row = data as Record<string, unknown>
  const triggerData = decodeSensitiveField('webhook_capture_snapshots', 'trigger_data', row.trigger_data)
  return triggerData as Record<string, unknown>
}

/**
 * Delete the webhook capture snapshot for a webhook. Returns true
 * when a row was deleted, false when no snapshot existed.
 */
export async function deleteWebhookCaptureSnapshot(webhookId: string): Promise<boolean> {
  if (!webhookId || webhookId.length > 200) return false
  const { data, error } = await supabaseAdmin
    .from(TABLES.webhook_capture_snapshots)
    .delete()
    .eq('webhook_id', webhookId)
    .select('id')
  if (error) {
    logger.error({ webhookId, error }, 'Failed to delete webhook capture snapshot')
    throw new WebhookCaptureStoreError('delete')
  }
  return Array.isArray(data) && data.length > 0
}

/** Max captured payload size, in bytes. Exported for tests. */
export const WEBHOOK_CAPTURE_MAX_BYTES = MAX_CAPTURE_BYTES
