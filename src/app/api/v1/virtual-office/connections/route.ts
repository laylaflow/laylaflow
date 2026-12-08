import { NextResponse } from 'next/server'
import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OfficeRunError, createConnection, readOfficeGraph, type CreateConnectionInput } from '@/services/virtual-office/office-node-engine'

function connectionErrorStatus(error: OfficeRunError): number {
  if (error.code === 'invalid') return 400
  if (error.code === 'not_found') return 404
  if (error.code === 'conflict') return 409
  return 500
}

// GET /api/v1/virtual-office/connections — directed connections in the graph.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      const graph = await readOfficeGraph(ctx.orgId)
      return ok({ connections: graph.connections })
    } catch {
      return serverError('Failed to load the node connections')
    }
  },
})

// POST /api/v1/virtual-office/connections — connect two nodes (directed).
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
    const input: CreateConnectionInput = {
      sourceNodeId: typeof body.sourceNodeId === 'string' ? body.sourceNodeId : '',
      targetNodeId: typeof body.targetNodeId === 'string' ? body.targetNodeId : '',
      label: typeof body.label === 'string' ? body.label : undefined,
      condition: typeof body.condition === 'string' ? body.condition : undefined,
      handoffNote: typeof body.handoffNote === 'string' ? body.handoffNote : undefined,
    }
    try {
      const connection = await createConnection(ctx.orgId, input)
      return ok({ connection })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        const status = connectionErrorStatus(error)
        return status === 500 ? serverError(error.message) : NextResponse.json({ success: false, error: error.message }, { status })
      }
      return serverError('Failed to create the connection')
    }
  },
})
