import { z } from 'zod'
import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const DepartmentAssignmentSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  departmentId: z.string().min(1).max(80).nullable(),
}).strict()

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (ctx.apiTokenId) return forbidden('Department assignment requires an interactive user session')
    const log = requestLogger(req, ctx)
    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024) }
    catch { return badRequest('Invalid or oversized department assignment') }
    const parsed = DepartmentAssignmentSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? 'Invalid department assignment')

    const { data, error } = await supabaseAdmin.rpc('update_virtual_office_desk_department', {
      p_org_id: ctx.orgId,
      p_desk_id: params.deskId,
      p_expected_revision: parsed.data.expectedRevision,
      p_department_id: parsed.data.departmentId,
    })
    if (error?.code === 'P0002') return notFound('Office desk not found')
    if (error?.code === '40001') return new Response(JSON.stringify({ success: false, error: 'The desk changed in another session. Refresh before reassigning it.', code: 'DESK_CHANGED' }), { status: 409, headers: { 'content-type': 'application/json' } })
    if (error?.code === '42501') return forbidden('The selected department is not active in this organization')
    if (error) {
      log.error({ error, deskId: params.deskId, orgId: ctx.orgId }, 'Virtual Office department assignment failed')
      return serverError('Could not assign the desk to a department')
    }
    return ok(data)
  },
})
export const { PATCH } = handlers
