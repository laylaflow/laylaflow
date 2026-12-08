import { NextResponse } from 'next/server'
import { badRequest, createHandlers, forbidden, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { assignAgentToDesk, moveDesk, OfficeDeskError, removeDesk, renameDesk, unseatDesk } from '@/services/virtual-office/desk-assignment'
import { OfficeRunError } from '@/services/virtual-office/office-runs'

// PATCH /api/v1/virtual-office/desks/[deskId] — one endpoint per desk action,
// chosen by `action`: "assign" (seat an AI Employee), "unseat" (back to an
// OPEN_SEAT — the desk stays on the floor), "move" (Arrange Desks), "rename" (role title) or "remove" (an added desk only).
export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const deskId = String(params.deskId || '')
    if (!deskId) return badRequest('deskId is required')

    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const action = typeof body.action === 'string' ? body.action : ''

    try {
      if (action === 'assign') {
        const agentId = typeof body.agentId === 'string' ? body.agentId : ''
        if (!agentId) return badRequest('agentId is required to seat an AI Employee')
        const desk = await assignAgentToDesk(ctx.orgId, ctx.userId, deskId, agentId)
        return ok({ desk })
      }
      if (action === 'unseat') {
        const desk = await unseatDesk(ctx.orgId, ctx.userId, deskId)
        return ok({ desk })
      }
      if (action === 'move') {
        const posX = Number(body.posX)
        const posY = Number(body.posY)
        if (!Number.isFinite(posX) || !Number.isFinite(posY)) return badRequest('posX and posY are required to move a desk')
        const roomId = typeof body.roomId === 'string' && body.roomId ? body.roomId : undefined
        const desk = await moveDesk(ctx.orgId, ctx.userId, deskId, { posX, posY, roomId })
        return ok({ desk })
      }
      if (action === 'rename') {
        const roleTitle = typeof body.roleTitle === 'string' ? body.roleTitle : ''
        const desk = await renameDesk(ctx.orgId, ctx.userId, deskId, roleTitle)
        return ok({ desk })
      }
      if (action === 'remove') {
        const removed = await removeDesk(ctx.orgId, ctx.userId, deskId)
        return ok({ removed })
      }
      return badRequest('Unknown desk action')
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'not_found') return notFound(error.message)
        if (error.code === 'invalid') return badRequest(error.message)
        if (error.code === 'forbidden') return forbidden(error.message)
        if (error.code === 'conflict') return NextResponse.json({ success: false, error: error.message }, { status: 409 })
        return serverError(error.message)
      }
      if (error instanceof OfficeRunError) {
        return forbidden(error.message)
      }
      return serverError('Failed to update the desk')
    }
  },
})
