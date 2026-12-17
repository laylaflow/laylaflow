import { badRequest, createHandlers, forbidden, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { readToolGrants } from '@/services/virtual-office/agent-tool-grants'
import { OfficeDeskError, offboardAgent, updateAgent } from '@/services/virtual-office/desk-assignment'

// PATCH /api/v1/virtual-office/agents/[agentId] — update an AI Employee's
// model, system prompt or tool list.
export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    try {
      if (ctx.role !== 'owner' && ctx.role !== 'admin' && (await readToolGrants(ctx.orgId, agentId)).length > 0) {
        return forbidden('This AI Employee has access to connected apps. Only owners and admins can change it.')
      }
      const agent = await updateAgent(ctx.orgId, ctx.userId, agentId, {
        systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        tools: Array.isArray(body.tools)
          ? body.tools.filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object').map(t => ({ name: String(t.name ?? ''), description: String(t.description ?? '') }))
          : undefined,
      })
      return ok({ agent })
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'not_found') return notFound(error.message)
        if (error.code === 'invalid') return badRequest(error.message)
        return serverError(error.message)
      }
      return serverError('Failed to update the AI Employee')
    }
  },
})

// DELETE /api/v1/virtual-office/agents/[agentId] — offboard: unseat (the
// desk stays on the floor as an OPEN_SEAT) and mark the employee OFFBOARDED.
export const { DELETE } = createHandlers({
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    try {
      await offboardAgent(ctx.orgId, ctx.userId, agentId)
      return ok({ offboarded: true })
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'not_found') return notFound(error.message)
        return serverError(error.message)
      }
      return serverError('Failed to offboard the AI Employee')
    }
  },
})
