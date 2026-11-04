import { createHandlers, ok, notFound, badRequest, forbidden, serverError, safeSingle, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateOrgSchema } from '@/lib/validations'
import logger, { requestLogger } from '@/lib/logger'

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

    if (Object.keys(updates).length === 1) {
      log.info({ id }, 'No fields to update')
      return ok({ message: 'No fields to update' })
    }

    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.organizations)
        .update(updates)
        .eq('id', id)
        .select('id, name, slug, plan, settings, created_at, updated_at'),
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
