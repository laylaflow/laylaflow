import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, getOrgProjectIds } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { getOfficeAgentRole, updateOfficeAgentRole, deleteOfficeAgentRole, CreateOfficeAgentRoleSchema, OfficeAgentRoleError } from '@/services/office-agent-roles'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET    /api/v1/office-agent-roles/{id} — get one role.
 * PATCH  /api/v1/office-agent-roles/{id} — update a role. Owner/admin.
 * DELETE /api/v1/office-agent-roles/{id} — delete a role. Owner/admin.
 */
const MAX_BODY_BYTES = 64 * 1024

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const role = await getOfficeAgentRole(params.id, ctx.orgId)
    if (!role) return notFound('Agent role not found')
    return ok(role)
  },

  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = CreateOfficeAgentRoleSchema.partial().safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid role update')

    if (parsed.data.knowledgeBaseIds && parsed.data.knowledgeBaseIds.length > 0) {
      const orgProjects = new Set(await getOrgProjectIds(ctx.orgId))
      if (parsed.data.knowledgeBaseIds.some(id => !orgProjects.has(id))) return badRequest('Knowledge must come from a project in this organization')
    }

    let role: Awaited<ReturnType<typeof updateOfficeAgentRole>>
    try { role = await updateOfficeAgentRole({ id: params.id, orgId: ctx.orgId, input: parsed.data }) }
    catch (error) {
      if (error instanceof OfficeAgentRoleError) {
        if (error.code === 'ROLE_HAS_REPORTS') return NextResponse.json({ success: false, error: error.message }, { status: 409 })
        return badRequest(error.message)
      }
      throw error
    }
    if (!role) return serverError('Failed to update agent role')
    log.info({ roleId: role.id }, 'Office agent role updated')
    return ok(role)
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    let deleted: boolean
    try { deleted = await deleteOfficeAgentRole(params.id, ctx.orgId) }
    catch (error) {
      if (error instanceof OfficeAgentRoleError) return NextResponse.json({ success: false, error: error.message }, { status: 409 })
      throw error
    }
    if (!deleted) return notFound('Agent role not found')
    return ok({ deleted: true })
  },
})

export const { GET, PATCH, DELETE } = handlers
