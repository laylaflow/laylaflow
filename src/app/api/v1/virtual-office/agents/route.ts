import { badRequest, createHandlers, forbidden, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { hireAgent, listAgents, OfficeDeskError } from '@/services/virtual-office/desk-assignment'

// GET /api/v1/virtual-office/agents — AI Employees on the payroll.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      const agents = await listAgents(ctx.orgId)
      return ok({ agents })
    } catch {
      return serverError('Failed to load AI Employees')
    }
  },
})

// POST /api/v1/virtual-office/agents — hire an AI Employee, optionally
// seating them straight into a desk (deskCode).
export const { POST } = createHandlers({
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const name = typeof body.name === 'string' ? body.name : ''
    const role = typeof body.roleTitle === 'string' ? body.roleTitle : typeof body.role === 'string' ? body.role : ''
    if (!name.trim() || !role.trim()) return badRequest('name and roleTitle are required')
    const model = typeof body.model === 'string' ? body.model : undefined
    const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : undefined
    const deskCode = typeof body.deskCode === 'string' && body.deskCode.trim() ? body.deskCode.trim() : undefined
    if (body.approvalRequiredTools !== undefined && ctx.role !== 'owner' && ctx.role !== 'admin') {
      return forbidden('Only owners and admins can choose which tools need approval.')
    }
    const approvalRequiredTools = Array.isArray(body.approvalRequiredTools)
      ? body.approvalRequiredTools.map(t => String(t)).filter(Boolean)
      : undefined
    const tools = Array.isArray(body.tools)
      ? body.tools
          .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object')
          .map(t => ({ name: String(t.name ?? ''), description: String(t.description ?? '') }))
      : undefined
    try {
      const agent = await hireAgent(ctx.orgId, ctx.userId, { name, roleTitle: role, model, systemPrompt, deskCode, tools, approvalRequiredTools })
      return ok({ agent })
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'invalid') return badRequest(error.message)
        if (error.code === 'forbidden') return forbidden(error.message)
        return serverError(error.message)
      }
      return serverError('Failed to hire the AI Employee')
    }
  },
})
