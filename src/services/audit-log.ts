import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { writeChainedAuditLog } from '@/services/audit-log-chaining'
import { encodeSensitiveField } from './data-encryption'

/**
 * Audit logging entry point used by all call sites.
 *
 * Preferred path: a hash-chained write (src/services/audit-log-chaining.ts,
 * migration 0096 adds entry_hash/prev_hash) so audit trails are
 * tamper-evident — SOC 2 / ISO 27001 requirement.
 *
 * Fallback semantics (never drop an audit event):
 *  - If the chained write fails for ANY reason (columns missing on an
 *    older DB, transient error, race), the event is still persisted via
 *    the plain insert below and a warning is logged. The caller only
 *    sees a failure if BOTH paths fail.
 *  - A structural failure (chain columns missing, i.e. migration 0096
 *    not applied) also flips the process-lifetime `chainMode` cache to
 *    'fallback' so later events skip the doomed chained read+insert.
 */
let chainMode: 'unknown' | 'active' | 'fallback' = 'unknown'

/** Extract a message from an Error OR a Supabase-style plain error object. */
function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return String(err)
}

/** Heuristic: does this error mean the chain columns are structurally unavailable? */
function isStructuralChainFailure(err: unknown): boolean {
  return /PGRST204|42703|does not exist|schema cache|could not find/i.test(errorMessage(err))
}

/** Test hook: reset the process-lifetime chain-mode cache between cases. */
export function __resetAuditChainStateForTests(): void {
  chainMode = 'unknown'
}

export async function writeAuditLog(params: {
  orgId: string
  userId?: string
  action: string
  resourceType: string
  resourceId?: string
  metadata?: Record<string, unknown>
  ipAddress?: string
  userAgent?: string
}) {
  // Preferred: tamper-evident chained write.
  if (chainMode !== 'fallback') {
    try {
      await writeChainedAuditLog(params)
      chainMode = 'active'
      return
    } catch (chainErr) {
      logger.warn(
        { err: chainErr, action: params.action, resourceType: params.resourceType },
        'audit: chained write failed — falling back to plain insert',
      )
      if (chainMode === 'unknown' && isStructuralChainFailure(chainErr)) {
        chainMode = 'fallback'
      }
    }
  }

  // Fallback: plain insert (identical shape to the pre-chaining writer).
  const { error } = await supabaseAdmin.from('audit_logs').insert({
    org_id: params.orgId,
    user_id: params.userId || null,
    action: params.action,
    resource_type: params.resourceType,
    resource_id: params.resourceId || null,
    metadata: encodeSensitiveField('audit_logs', 'metadata', params.metadata || {}),
    ip_address: params.ipAddress || null,
    user_agent: params.userAgent || null,
  })
  if (error) throw error
}
