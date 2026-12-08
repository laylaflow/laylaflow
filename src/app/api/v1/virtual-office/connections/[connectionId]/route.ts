import { NextResponse } from 'next/server'
import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OfficeRunError, deleteConnection } from '@/services/virtual-office/office-node-engine'

// DELETE /api/v1/virtual-office/connections/[connectionId] — remove a
// directed connection between two nodes.
export const { DELETE } = createHandlers({
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const connectionId = String(params.connectionId || '')
    if (!connectionId) return badRequest('connectionId is required')
    try {
      await deleteConnection(ctx.orgId, connectionId)
      return ok({ deleted: true })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        if (error.code === 'not_found') return NextResponse.json({ success: false, error: error.message }, { status: 404 })
        if (error.code === 'conflict') return NextResponse.json({ success: false, error: error.message }, { status: 409 })
        return serverError(error.message)
      }
      return serverError('Failed to delete the connection')
    }
  },
})
