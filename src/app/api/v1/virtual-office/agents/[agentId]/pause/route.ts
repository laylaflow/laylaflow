import { badRequest, createHandlers, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { writeAuditLog } from '@/services/audit-log'
import { AgentOutcomeError, setAgentPaused } from '@/services/virtual-office/agent-outcomes'

async function change(orgId: string, userId: string, agentId: string, paused: boolean, reason: unknown) {
  await setAgentPaused(orgId, userId, agentId, paused, reason)
  await writeAuditLog({ orgId, userId, action: paused ? 'office_agent.paused' : 'office_agent.resumed', resourceType: 'virtual_office_agent', resourceId: agentId, metadata: {} }).catch(() => undefined)
}

function failure(error: unknown) {
  if (error instanceof AgentOutcomeError) return error.code === 'not_found' ? notFound(error.message) : badRequest(error.message)
  return serverError('Could not change the agent')
}

// POST pauses an AI Employee (its desk steps stop with a clear message); DELETE resumes it. Owners and admins only.
export const { POST, DELETE } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin']); if (denied) return denied
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    const body = await req.json().catch(() => ({})) as Record<string, unknown>
    try { await change(ctx.orgId, ctx.userId, agentId, true, body.reason); return ok({ paused: true }) } catch (error) { return failure(error) }
  },
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin']); if (denied) return denied
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    try { await change(ctx.orgId, ctx.userId, agentId, false, null); return ok({ paused: false }) } catch (error) { return failure(error) }
  },
})
