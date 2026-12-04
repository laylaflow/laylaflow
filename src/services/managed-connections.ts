/**
 * Managed connections — the enforcement side of company-owned connections.
 *
 * An owner or admin designates an app (a connector key, the same string
 * `credentials.integration_id` stores) and pins one company connection for it
 * (migration 0219, `org_managed_connections`). While a designation exists:
 *
 *   - Run time: every connector operation and vault resolution that uses the
 *     app must run on the pinned connection. Anything else fails closed with
 *     MANAGED_CONNECTION_REQUIRED (see integration-manager.ts and
 *     execution-engine.ts).
 *   - Publish time: buildDraftReview reports a managedConnectionViolation for
 *     every step that points elsewhere, and the publish gate refuses until the
 *     definition names the company connection.
 *
 * Designations are read on a short TTL so a hot loop through thousands of
 * records does not query the designation table per record; admin writes call
 * invalidateManagedConnectionsCache so a change takes effect immediately.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

export interface ManagedConnectionDesignation {
  id: string
  integrationKey: string
  credentialId: string
  credentialName: string
  createdAt: string
}

export interface ManagedConnectionMap {
  /** integration key -> the pinned company connections for that app. */
  byIntegration: Map<string, ManagedConnectionDesignation[]>
}

interface CacheEntry {
  map: ManagedConnectionMap
  expiresAt: number
}

const TTL_MS = 30_000

const globalForManagedConnections = globalThis as unknown as {
  managedConnectionsCache: Map<string, CacheEntry> | undefined
}

const cache = globalForManagedConnections.managedConnectionsCache ?? new Map<string, CacheEntry>()
globalForManagedConnections.managedConnectionsCache = cache

export function invalidateManagedConnectionsCache(orgId?: string): void {
  if (!orgId) cache.clear()
  else cache.delete(orgId)
}

/** Read every designation for the org (cached for a short TTL). */
export async function loadManagedConnections(orgId: string): Promise<ManagedConnectionDesignation[]> {
  const map = await loadManagedConnectionMap(orgId)
  return Array.from(map.byIntegration.values()).flat()
}

export async function loadManagedConnectionMap(orgId: string): Promise<ManagedConnectionMap> {
  const cached = cache.get(orgId)
  if (cached && cached.expiresAt > Date.now()) return cached.map

  const { data, error } = await supabaseAdmin
    .from(TABLES.org_managed_connections)
    .select('id, org_id, integration_key, credential_id, created_at, credentials!inner(name)')
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })

  if (error) {
    // The designation table not existing yet (PGRST205 — migration 0219 not
    // applied on this environment) means no designations can exist: the
    // policy layer is simply not deployed, so treat it as "no app is
    // managed" rather than failing every run and publish during rollout.
    // Every other lookup failure fails closed — an outage must never
    // silently disable an org's connection policy.
    if ((error as { code?: string }).code === 'PGRST205') {
      logger.warn({ orgId }, 'Managed connection table not deployed yet; treating as no designations')
      const empty: ManagedConnectionMap = { byIntegration: new Map() }
      cache.set(orgId, { map: empty, expiresAt: Date.now() + TTL_MS })
      return empty
    }
    // Fail closed: a lookup failure must not silently disable the policy.
    logger.error({ orgId, error }, 'Managed connection designation lookup failed')
    throw new Error('Managed connection policy lookup failed')
  }

  const byIntegration = new Map<string, ManagedConnectionDesignation[]>()
  for (const row of (data || []) as Array<Record<string, unknown>>) {
    const designation: ManagedConnectionDesignation = {
      id: String(row.id),
      integrationKey: String(row.integration_key),
      credentialId: String(row.credential_id),
      credentialName: String((row.credentials as Record<string, unknown> | null)?.name || 'company connection'),
      createdAt: String(row.created_at),
    }
    const existing = byIntegration.get(designation.integrationKey)
    if (existing) existing.push(designation)
    else byIntegration.set(designation.integrationKey, [designation])
  }

  const map: ManagedConnectionMap = { byIntegration }
  cache.set(orgId, { map, expiresAt: Date.now() + TTL_MS })
  return map
}

/**
 * The run-time gate. `ok: false` means the app is managed and this credential
 * is not one of its company connections; the message names the connection the
 * step must run on. An app with no designation is always allowed.
 */
export async function assertManagedConnectionAllowed(
  orgId: string,
  integrationKey: string,
  credentialId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let map: ManagedConnectionMap
  try {
    map = await loadManagedConnectionMap(orgId)
  } catch {
    return { ok: false, error: 'Managed connection policy is temporarily unavailable; try the run again' }
  }
  const designations = map.byIntegration.get(integrationKey)
  if (!designations || designations.length === 0) return { ok: true }

  const allowed = designations.some(designation => designation.credentialId === credentialId)
  if (allowed) return { ok: true }

  const names = designations.map(d => `"${d.credentialName}"`).join(', ')
  return {
    ok: false,
    error: `This app is managed by your organization: steps using it must run on the company connection ${names}. Switch the step's connection and retry.`,
  }
}

/**
 * Publish-time projection: does this step's selected credential satisfy the
 * app's designation? Returns the reason string when it does not, or null when
 * the app is unmanaged or the step runs on a company connection.
 */
export function managedConnectionViolationReason(
  map: ManagedConnectionMap,
  integrationKey: string,
  credentialId: string,
): string | null {
  const designations = map.byIntegration.get(integrationKey)
  if (!designations || designations.length === 0) return null
  if (designations.some(designation => designation.credentialId === credentialId)) return null
  const names = designations.map(d => `"${d.credentialName}"`).join(', ')
  return `This app is managed by your organization — it may only run on the company connection ${names}.`
}
