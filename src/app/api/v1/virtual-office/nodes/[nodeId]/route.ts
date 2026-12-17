import { NextResponse } from 'next/server'
import { badRequest, createHandlers, forbidden, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { configHasApp } from '@/services/virtual-office/office-role-rules'
import { OfficeRunError, deleteNode, updateNode, type UpdateNodeInput } from '@/services/virtual-office/office-node-engine'

function nodeErrorStatus(error: OfficeRunError): number {
  if (error.code === 'invalid') return 400
  if (error.code === 'not_found') return 404
  if (error.code === 'conflict') return 409
  return 500
}

// PATCH /api/v1/virtual-office/nodes/[nodeId] — edit a node's label,
// position, desk binding or config (Office Node Studio).
export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const nodeId = String(params.nodeId || '')
    if (!nodeId) return badRequest('nodeId is required')
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    if (configHasApp(body.config) && ctx.role !== 'owner' && ctx.role !== 'admin') {
      return forbidden('Only owners and admins can change a step that acts in a connected app.')
    }
    const position = (body.position && typeof body.position === 'object' ? body.position : undefined) as { x: number; y: number } | undefined
    const patch: UpdateNodeInput = {
      label: typeof body.label === 'string' ? body.label : undefined,
      deskCode: body.deskCode === null ? null : typeof body.deskCode === 'string' && body.deskCode.trim() ? body.deskCode.trim() : undefined,
      position,
      config: body.config,
    }
    try {
      const node = await updateNode(ctx.orgId, nodeId, patch)
      return ok({ node })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        const status = nodeErrorStatus(error)
        return status === 500 ? serverError(error.message) : NextResponse.json({ success: false, error: error.message }, { status })
      }
      return serverError('Failed to update the node')
    }
  },
})

// DELETE /api/v1/virtual-office/nodes/[nodeId] — remove a node (its
// connections are removed with it by the database cascade).
export const { DELETE } = createHandlers({
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const nodeId = String(params.nodeId || '')
    if (!nodeId) return badRequest('nodeId is required')
    try {
      await deleteNode(ctx.orgId, nodeId)
      return ok({ deleted: true })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        const status = nodeErrorStatus(error)
        return status === 500 ? serverError(error.message) : NextResponse.json({ success: false, error: error.message }, { status })
      }
      return serverError('Failed to delete the node')
    }
  },
})
