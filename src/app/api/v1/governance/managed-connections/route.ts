import { createHandlers, badRequest, created, forbidden, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { loadManagedConnections, invalidateManagedConnectionsCache } from '@/services/managed-connections'
import { z } from 'zod'

/**
 * /api/v1/governance/managed-connections — the org's company-owned connection
 * designations. While a row exists, the app may only run on the pinned
 * credential: the runtime refuses other connections with
 * MANAGED_CONNECTION_REQUIRED and the publish gate refuses definitions that
 * point elsewhere. Writes are owner/admin only (a tenant-level decision);
 * reads are member and above. API tokens are denied by default — the
 * api-token scope map has no entry for this namespace, so requiredApiTokenScope
 * returns null and the handler fails closed.
 */

const BODY_LIMIT = 16 * 1024

const CreateManagedConnectionSchema = z.object({
  /** The connector key the designation locks (credentials.integration_id). */
  integrationKey: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Invalid app key').max(64),
  /** The company connection steps must run on. */
  credentialId: z.string().min(1).max(200),
}).strict()

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    try {
      const designations = await loadManagedConnections(ctx.orgId)
      return ok(designations)
    } catch (error) {
      log.error({ error }, 'Failed to fetch managed connections')
      return serverError('Failed to fetch managed connections')
    }
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    try {
      const limit = await checkRateLimit(`managed-connection-write:${ctx.userId}`, 20, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Managed connection management is temporarily unavailable')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, BODY_LIMIT) } catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = CreateManagedConnectionSchema.safeParse(body)
    if (!parsed.success) return badRequest('Invalid managed connection payload', parsed.error.issues)

    const { integrationKey, credentialId } = parsed.data

    // The app must be a real connector, and the credential must be one of this
    // org's connections for exactly that app — a designation may never pin an
    // app to a credential that serves another one, or to another org's secret.
    if (!loadIntegrationManifest(integrationKey)) return badRequest(`Unknown app "${integrationKey}"`)

    const { data: credential } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, integration_id, name, projects!inner(org_id)')
      .eq('id', credentialId)
      .eq('projects.org_id', ctx.orgId)
      .maybeSingle()
    if (!credential) return forbidden('Connection not found in your organization')
    const credentialRow = credential as Record<string, unknown>
    if (String(credentialRow.integration_id) !== integrationKey) {
      return badRequest('That connection serves a different app — pick a connection for the app you are designating')
    }

    const { data, error } = await supabaseAdmin
      .from(TABLES.org_managed_connections)
      .insert({
        org_id: ctx.orgId,
        integration_key: integrationKey,
        credential_id: credentialId,
        created_by: ctx.userId,
      })
      .select('id, org_id, integration_key, credential_id, created_by, created_at')
      .single()
    if (error) {
      // The unique (org, app, connection) index makes double-designation a 400.
      if (error.code === '23505') return badRequest('This app already runs on that company connection')
      log.error({ error }, 'Failed to create managed connection designation')
      return serverError('Failed to create the managed connection designation')
    }

    // Admin writes bypass the short TTL so the change is enforced immediately.
    invalidateManagedConnectionsCache(ctx.orgId)
    log.info({ designationId: data.id, integrationKey }, 'Managed connection designation created')
    return created({
      id: data.id,
      integrationKey: data.integration_key,
      credentialId: data.credential_id,
      credentialName: String(credentialRow.name || 'company connection'),
      createdAt: data.created_at,
    })
  },
})

export const { GET, POST } = handlers
