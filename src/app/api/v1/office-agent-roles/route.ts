import { createHandlers, ok, badRequest, serverError, requireOrgRole, getOrgProjectIds } from '@/lib/api-handler'
import { createOfficeAgentRole, listOfficeAgentRoles, CreateOfficeAgentRoleSchema, OfficeAgentRoleError } from '@/services/office-agent-roles'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET  /api/v1/office-agent-roles — list active agent roles for the org.
 * POST /api/v1/office-agent-roles — create a new agent role.
 *
 * Member-and-above for GET; owner/admin for POST.
 */
const MAX_BODY_BYTES = 64 * 1024

const handlers = createHandlers({
  async GET(_req, ctx) {
    const roles = await listOfficeAgentRoles(ctx.orgId)
    return ok(roles)
  },

  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = CreateOfficeAgentRoleSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid role definition')

    if (parsed.data.knowledgeBaseIds.length > 0) {
      const orgProjects = new Set(await getOrgProjectIds(ctx.orgId))
      if (parsed.data.knowledgeBaseIds.some(id => !orgProjects.has(id))) {
        return badRequest('Knowledge must come from a project in this organization')
      }
    }

    let role: Awaited<ReturnType<typeof createOfficeAgentRole>>
    try { role = await createOfficeAgentRole({ orgId: ctx.orgId, userId: ctx.userId, input: parsed.data }) }
    catch (error) {
      if (error instanceof OfficeAgentRoleError) return badRequest(error.message)
      throw error
    }
    if (!role) return serverError('Failed to create agent role (a role with this name may already exist)')
    log.info({ roleId: role.id, name: role.name, roleType: role.roleType }, 'Office agent role created')
    return ok(role)
  },
})

export const { GET, POST } = handlers
