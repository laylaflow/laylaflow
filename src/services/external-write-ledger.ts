/**
 * Attempt-fenced idempotency guard for app writes (migration 0238). See the migration for the states.
 *
 * `claimExternalWrite` fails closed: when the ledger cannot be reached the write is blocked rather than
 * risked. `finishExternalWrite` never throws: the write already happened, and a lost record only means a
 * later replay is stopped as "outcome unknown" (safe) instead of returning the stored result.
 */
import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { redactSensitive } from '@/lib/redaction'

export const MAX_STORED_RESULT_BYTES = 64 * 1024

export type ExternalWriteClaim =
  | { state: 'claimed'; claimToken: string }
  | { state: 'done'; result: Record<string, unknown> | null }
  | { state: 'in_flight' }

export interface ExternalWriteRef {
  executionId: string
  nodeId: string
  writeKey: string
  nodeExecutionId?: string
}

export interface ExternalWriteAttemptRef extends ExternalWriteRef {
  claimToken: string
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]))
  }
  return value
}

/**
 * Identity of one intended write: the same app, connection, operation and payload (and loop position)
 * always give the same key, in any property order. A different payload is a different write.
 */
export function externalWriteKey(parts: { integration: string; operation: string; credentialId: string; input: unknown; loopIndex?: number }): string {
  const raw = JSON.stringify(canonical([parts.integration, parts.operation, parts.credentialId, parts.input, parts.loopIndex ?? null]))
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export async function claimExternalWrite(ref: ExternalWriteRef & { orgId?: string; operation: string }): Promise<ExternalWriteClaim> {
  const { data, error } = await supabaseAdmin.rpc('claim_external_write', {
    p_execution_id: ref.executionId,
    p_node_id: ref.nodeId,
    p_write_key: ref.writeKey,
    p_org_id: ref.orgId ?? null,
    p_operation: ref.operation,
    p_node_execution_id: ref.nodeExecutionId ?? null,
  })
  if (error) {
    logger.warn({ executionId: ref.executionId, nodeId: ref.nodeId, error: error.message }, 'External write ledger could not claim the write')
    throw new Error('The write guard could not verify this change, so it was not sent.')
  }
  const state = (data as { state?: unknown } | null)?.state
  if (state === 'claimed') {
    const claimToken = (data as { claim_token?: unknown }).claim_token
    if (typeof claimToken !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claimToken)) {
      throw new Error('The write guard returned no valid attempt identity, so the change was not sent.')
    }
    return { state, claimToken }
  }
  if (state === 'in_flight') return { state }
  if (state === 'done') {
    const result = (data as { result?: unknown }).result
    return { state, result: result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : null }
  }
  throw new Error('The write guard returned an unreadable answer, so the change was not sent.')
}

export async function finishExternalWrite(ref: ExternalWriteAttemptRef, outcome: { status: 'done'; result: Record<string, unknown> } | { status: 'failed'; errorCode?: string }): Promise<void> {
  try {
    let result: Record<string, unknown> | null = null
    if (outcome.status === 'done') {
      const redacted = redactSensitive(outcome.result) as Record<string, unknown>
      // Too large to keep: record that it was sent, without the body.
      result = Buffer.byteLength(JSON.stringify(redacted ?? {}), 'utf8') <= MAX_STORED_RESULT_BYTES ? redacted : null
    }
    const { data, error } = await supabaseAdmin.rpc('finish_external_write', {
      p_execution_id: ref.executionId,
      p_node_id: ref.nodeId,
      p_write_key: ref.writeKey,
      p_claim_token: ref.claimToken,
      p_status: outcome.status,
      p_result: result,
      p_error_code: outcome.status === 'failed' ? (outcome.errorCode ?? null) : null,
    })
    if (error) logger.error({ executionId: ref.executionId, nodeId: ref.nodeId, error: error.message }, 'External write ledger could not record the outcome')
    else if (data === false) logger.warn({ executionId: ref.executionId, nodeId: ref.nodeId }, 'Ignored stale external write completion from a superseded attempt')
  } catch (error) {
    logger.error({ executionId: ref.executionId, nodeId: ref.nodeId, error: error instanceof Error ? error.message : String(error) }, 'External write ledger threw while recording the outcome')
  }
}
