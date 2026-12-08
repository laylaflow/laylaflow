/**
 * Chained audit log — tamper-evident hash-chained audit logging.
 *
 * The production entry point is writeAuditLog (src/services/audit-log.ts),
 * which routes every audit event through writeChainedAuditLog below and
 * falls back to a plain insert if the chained path fails (e.g. migration
 * 0096 not applied).
 *
 * SOC 2 / ISO 27001 requirement: audit logs must be tamper-evident.
 * Hash chaining means that if someone modifies or deletes a row,
 * the chain breaks and a verifyChain() call detects the tampering.
 *
 * The hash is SHA-256 of:
 *   prev_hash + org_id + user_id + action + resource_type + resource_id + created_at
 *
 * The chain is per-organization (each org has its own chain).
 */

import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/lib/db'
import { encodeSensitiveField } from './data-encryption'

const MAX_CHAIN_ATTEMPTS = 8

/**
 * Write an audit log entry with hash chaining. Finds the previous
 * entry for this org (the most recent one with an entry_hash),
 * computes the current entry's hash from prev_hash + entry fields,
 * and inserts the row.
 *
 * Returns the entry_hash of the new row.
 */
export async function writeChainedAuditLog(params: {
  orgId: string
  userId?: string
  action: string
  resourceType: string
  resourceId?: string
  metadata?: Record<string, unknown>
  ipAddress?: string
  userAgent?: string
}): Promise<string> {
  // Two writers can read the same previous entry at the same moment. The unique index on
  // (org_id, prev_hash) (migration 0107) lets only one of them win; the other gets a unique
  // violation, re-reads the new tip and tries again, so the chain never forks.
  for (let attempt = 1; ; attempt++) {
    // Find the previous entry for this org (most recent with an entry_hash).
    const { data: prevEntry, error: prevError } = await supabaseAdmin
      .from('audit_logs')
      .select('entry_hash, created_at')
      .eq('org_id', params.orgId)
      .not('entry_hash', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // Surface read failures (e.g. migration 0096 not applied and the
    // entry_hash column missing): silently defaulting to GENESIS would
    // insert a row claiming a chain position it cannot have. Callers
    // (writeAuditLog) fall back to the plain insert on this error.
    if (prevError) throw prevError

    const prevHash = prevEntry?.entry_hash ?? 'GENESIS'
    // Every entry is strictly later than the one before it, so ordering by created_at is the chain order.
    const prevMs = prevEntry?.created_at ? Date.parse(String(prevEntry.created_at)) : Number.NEGATIVE_INFINITY
    const now = new Date(Math.max(Date.now(), prevMs + 1)).toISOString()

    // Compute the entry hash: SHA-256(prev_hash + org_id + user_id + action +
    // resource_type + resource_id + created_at).
    const entryHash = computeEntryHash({
      prevHash,
      orgId: params.orgId,
      userId: params.userId ?? '',
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? '',
      createdAt: now,
    })

    // Insert the row with both hashes. created_at is set EXPLICITLY to the
    // exact instant used in the hash: verifyAuditChain recomputes the hash
    // from the STORED created_at, so relying on the DB default now() would
    // drift from this client timestamp and break verification for every
    // entry.
    const { error } = await supabaseAdmin.from('audit_logs').insert({
      org_id: params.orgId,
      user_id: params.userId || null,
      action: params.action,
      resource_type: params.resourceType,
      resource_id: params.resourceId || null,
      metadata: encodeSensitiveField('audit_logs', 'metadata', params.metadata || {}),
      ip_address: params.ipAddress || null,
      user_agent: params.userAgent || null,
      entry_hash: entryHash,
      prev_hash: prevHash,
      created_at: now,
    })

    if (!error) return entryHash
    const lostRace = (error as { code?: string }).code === '23505'
    if (!lostRace || attempt >= MAX_CHAIN_ATTEMPTS) throw error
  }
}

/**
 * Verify the audit log chain for an org. Returns the first broken
 * entry (where the hash doesn't match the recomputed value), or null
 * if the chain is intact.
 *
 * A broken chain means someone modified or deleted a row.
 */
export async function verifyAuditChain(orgId: string): Promise<{
  valid: boolean
  brokenAtId?: string
  brokenAtHash?: string
  expectedHash?: string
  totalEntries: number
  chainedEntries: number
}> {
  // Read in pages (a single query returns at most 1,000 rows) and stop on a database error: an
  // unreadable log must never be reported as an intact one.
  const PAGE = 1000
  let prevHash = 'GENESIS'
  let examined = 0
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseAdmin
      .from('audit_logs')
      .select('id, entry_hash, prev_hash, org_id, user_id, action, resource_type, resource_id, created_at')
      .eq('org_id', orgId)
      .not('entry_hash', 'is', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`Could not read the audit log: ${error.message}`)
    const entries = data ?? []

    for (const entry of entries) {
      examined += 1
      const broken = (expectedHash: string) => ({
        valid: false as const,
        brokenAtId: entry.id as string,
        brokenAtHash: entry.entry_hash as string,
        expectedHash,
        totalEntries: examined,
        chainedEntries: examined,
      })
      // Check prev_hash continuity.
      if (entry.prev_hash !== prevHash) return broken(prevHash)

      // Recompute the hash from the stored created_at so the check is deterministic.
      const recomputed = computeEntryHash({
        prevHash: entry.prev_hash,
        orgId: entry.org_id,
        userId: entry.user_id ?? '',
        action: entry.action,
        resourceType: entry.resource_type,
        resourceId: entry.resource_id ?? '',
        createdAt: new Date(entry.created_at).toISOString(),
      })
      if (recomputed !== entry.entry_hash) return broken(recomputed)
      prevHash = entry.entry_hash
    }
    if (entries.length < PAGE) break
  }

  return { valid: true, totalEntries: examined, chainedEntries: examined }
}

/** Compute the hash for a given set of audit log fields. Pure function
 *  — exported for testing. */
export function computeEntryHash(params: {
  prevHash: string
  orgId: string
  userId: string
  action: string
  resourceType: string
  resourceId: string
  createdAt: string
}): string {
  const hashInput = [
    params.prevHash,
    params.orgId,
    params.userId,
    params.action,
    params.resourceType,
    params.resourceId,
    params.createdAt,
  ].join('|')
  return createHash('sha256').update(hashInput).digest('hex')
}
