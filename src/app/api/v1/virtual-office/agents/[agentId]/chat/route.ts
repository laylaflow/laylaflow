import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { chatWithAgent, cleanHistory } from '@/services/virtual-office/agent-chat'

// POST /api/v1/virtual-office/agents/[agentId]/chat — test conversation with a seated AI Employee.
// Uses the org's AI budget like a real run; nothing is sent, changed or saved.
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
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
    if (typeof body.message !== 'string' || !body.message.trim()) return badRequest('message is required')
    try {
      const result = await chatWithAgent(ctx.orgId, agentId, body.message, cleanHistory(body.history))
      if (!result.ok) return NextResponse.json({ success: false, error: result.message, ...(result.code ? { code: result.code } : {}) }, { status: result.status })
      return ok({ reply: result.reply, model: result.model, tokens: result.tokens, searched: result.searched })
    } catch {
      return serverError('The chat could not run')
    }
  },
})
