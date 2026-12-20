import { NextResponse } from 'next/server'
import { badRequest, createHandlers, forbidden, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OfficeRunError, createNode, readOfficeGraph, type CreateNodeInput } from '@/services/virtual-office/office-node-engine'
import { configHasApp } from '@/services/virtual-office/office-role-rules'
import type { WorkflowNodeType } from '@/lib/office-types'

function nodeErrorStatus(error: OfficeRunError): number {
  if (error.code === 'invalid') return 400
  if (error.code === 'not_found') return 404
  if (error.code === 'conflict' || error.code === 'guardrail' || error.code === 'paused' || error.code === 'run_cap') return 409
  return 500
}

// GET /api/v1/virtual-office/nodes — the org's Office Node Studio graph.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      const graph = await readOfficeGraph(ctx.orgId)
      return ok(graph)
    } catch {
      return serverError('Failed to load the office graph')
    }
  },
})

// POST /api/v1/virtual-office/nodes — add a node to the graph.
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
    if (configHasApp(body.config) && ctx.role !== 'owner' && ctx.role !== 'admin') {
      return forbidden('Only owners and admins can add a step that acts in a connected app.')
    }
    const type = String(body.type || '') as WorkflowNodeType
    const position = (body.position && typeof body.position === 'object' ? body.position : {}) as Record<string, unknown>
    const input: CreateNodeInput = {
      type,
      label: typeof body.label === 'string' ? body.label : undefined,
      deskCode: typeof body.deskCode === 'string' && body.deskCode.trim() ? body.deskCode.trim() : undefined,
      position: {
        x: Number(position.x ?? NaN),
        y: Number(position.y ?? NaN),
      },
      config: body.config,
    }
    try {
      const node = await createNode(ctx.orgId, input)
      return ok({ node })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        const status = nodeErrorStatus(error)
        return status === 500 ? serverError(error.message) : NextResponse.json({ success: false, error: error.message }, { status })
      }
      return serverError('Failed to create the node')
    }
  },
})
