import { badRequest, createHandlers, forbidden, notFound, ok, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { AgentToolGrantError, readToolGrants, writeToolGrants } from '@/services/virtual-office/agent-tool-grants'
import { MAX_TOOL_GRANTS_PER_AGENT, parseToolGrants, toolsUnavailableReason } from '@/services/virtual-office/agent-tool-rules'

async function loadAgent(orgId: string, agentId: string): Promise<{ model: string } | null> {
  const { data } = await supabaseAdmin.from('virtual_office_agents').select('id,model').eq('id', agentId).eq('org_id', orgId).maybeSingle()
  return data ? { model: String((data as { model?: string }).model ?? '') } : null
}

// GET /api/v1/virtual-office/agents/[agentId]/tools: the connected apps this AI Employee may use, and whether its
// current model can use tools at all. PUT replaces the list (owners and admins). An empty list means no tools.
export const { GET, PUT } = createHandlers({
  async GET(_req, ctx, params) {
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    try {
      const agent = await loadAgent(ctx.orgId, agentId)
      if (!agent) return notFound('That AI Employee no longer exists.')
      return ok({ grants: await readToolGrants(ctx.orgId, agentId), maxGrants: MAX_TOOL_GRANTS_PER_AGENT, unavailableReason: toolsUnavailableReason(agent.model) })
    } catch {
      return serverError('The tool access list could not be loaded')
    }
  },

  async PUT(req, ctx, params) {
    const agentId = String(params.agentId || '')
    if (!agentId) return badRequest('agentId is required')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only owners and admins can give an AI Employee access to connected apps.')
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const grants = parseToolGrants(body.grants)
    if (!grants) return badRequest(`grants must be a list of up to ${MAX_TOOL_GRANTS_PER_AGENT} connections, each with a credentialId and allowProposals true or false`)
    try {
      await writeToolGrants(ctx.orgId, agentId, grants, ctx.userId)
      const agent = await loadAgent(ctx.orgId, agentId)
      return ok({ grants, maxGrants: MAX_TOOL_GRANTS_PER_AGENT, unavailableReason: agent ? toolsUnavailableReason(agent.model) : null })
    } catch (error) {
      if (error instanceof AgentToolGrantError) return badRequest(error.message)
      return serverError('The tool access list could not be saved')
    }
  },
})
