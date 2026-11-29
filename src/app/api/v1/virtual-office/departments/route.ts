import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { createDepartment, listDepartments, OfficeDeskError } from '@/services/virtual-office/desk-assignment'

// GET /api/v1/virtual-office/departments — departments for the floor filter.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      const departments = await listDepartments(ctx.orgId)
      return ok({ departments })
    } catch {
      return serverError('Failed to load departments')
    }
  },
})

// POST /api/v1/virtual-office/departments — add a custom department
// (Manage departments). The four defaults are seeded; these extend them.
export const { POST } = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const name = typeof body.name === 'string' ? body.name : ''
    const color = typeof body.color === 'string' ? body.color : undefined
    if (!name.trim()) return badRequest('name is required')
    try {
      const department = await createDepartment(ctx.orgId, ctx.userId, name, color)
      return ok({ department })
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'invalid') return badRequest(error.message)
        return serverError(error.message)
      }
      return serverError('Failed to create the department')
    }
  },
})
