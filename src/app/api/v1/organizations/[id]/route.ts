import { createHandlers, ok, notFound, badRequest, forbidden, serverError, safeSingle, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateOrgSchema } from '@/lib/validations'
import { verifiedFactorIds } from '@/lib/mfa'
import { countActiveOrgSamlConnections } from '@/lib/sso'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const id = params.id

    // AUDIT-001 fix: verify the requested org is the caller's own org before
    // returning anything. Without this, any authenticated user could read
    // any organization by ID.
    const resource = await verifyOrgAccess(TABLES.organizations, id, ctx.orgId)
    if (!resource) {
      log.warn({ id, orgId: ctx.orgId }, 'Organization not found or not owned by caller')
      return notFound('Organization not found')
    }

    log.info({ id }, 'Fetched organization')
    return ok(resource)
  },

  async PUT(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const id = params.id

    // AUDIT-001 fix: verify the requested org is the caller's own org before
    // allowing any mutation. Without this, any authenticated user could
    // rename or reconfigure any organization by ID.
    const existing = await verifyOrgAccess(TABLES.organizations, id, ctx.orgId)
    if (!existing) {
      log.warn({ id, orgId: ctx.orgId }, 'Organization not found or not owned by caller')
      return notFound('Organization not found')
    }

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    if (!['owner', 'admin'].includes(ctx.role)) {
      return forbidden('Only owners and admins can update organization settings')
    }

    const result = validateInput(UpdateOrgSchema, body)
    if ('error' in result) {
      log.warn({ id, issues: result.issues }, 'Organization update validation failed')
      return badRequest(result.error)
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (result.data.name !== undefined) updates.name = result.data.name
    if (result.data.settings !== undefined) updates.settings = result.data.settings
    if (result.data.require_mfa !== undefined) updates.require_mfa = result.data.require_mfa
    if (result.data.require_sso !== undefined) updates.require_sso = result.data.require_sso

    // Do not let the last person able to sign in lock themselves out: enabling two-factor for
    // everyone is refused while the acting owner/admin has no verified factor of their own. If
    // the factor lookup cannot answer, enabling is refused too (the safe direction).
    if (result.data.require_mfa === true && existing.require_mfa !== true) {
      let factorIds: string[] = []
      try { factorIds = await verifiedFactorIds(ctx.userId) } catch { factorIds = [] }
      if (factorIds.length === 0) {
        return badRequest('Enroll in two-factor sign-in for your own account before requiring it for the whole organization')
      }
    }

    // Single sign-on is only turned on with something behind it: enabling is refused while the
    // organization has no active identity-provider connection, because a requirement nobody can
    // satisfy locks everyone out, including the people able to switch it off. If the connection
    // lookup cannot answer, enabling is refused too (the safe direction).
    if (result.data.require_sso === true && existing.require_sso !== true) {
      const activeConnections = await countActiveOrgSamlConnections(id)
      if (activeConnections === 0) {
        return badRequest('Register a working single sign-on connection before requiring it for the whole organization')
      }
    }

    if (Object.keys(updates).length === 1) {
      log.info({ id }, 'No fields to update')
      return ok({ message: 'No fields to update' })
    }

    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.organizations)
        .update(updates)
        .eq('id', id)
        .select('id, name, slug, plan, settings, require_mfa, require_sso, created_at, updated_at'),
    )

    if (error || !data) {
      log.error({ error, id }, 'Failed to update organization')
      return serverError('Failed to update organization')
    }

    log.info({ id, fields: Object.keys(updates) }, 'Organization updated')
    return ok(data)
  },
})

export const { GET, PUT } = handlers
