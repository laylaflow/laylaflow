import { NextResponse } from 'next/server'
import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OfficeRunError, listRuns } from '@/services/virtual-office/office-runs'
import { executeOfficeGraphRun } from '@/services/virtual-office/office-node-engine'

function runErrorStatus(error: OfficeRunError): number {
  if (error.code === 'paused' || error.code === 'run_cap' || error.code === 'guardrail') return 409
  if (error.code === 'not_found') return 404
  if (error.code === 'invalid') return 400
  if (error.code === 'unavailable') return 503
  return 500
}

// GET /api/v1/virtual-office/runs — recent office runs (newest first).
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const limitParam = Number(new URL(req.url).searchParams.get('limit') || '50')
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 100) : 50
    try {
      const runs = await listRuns(ctx.orgId, limit)
      return ok({ runs })
    } catch {
      return serverError('Failed to load office runs')
    }
  },
})

// POST /api/v1/virtual-office/runs — start a run: when the org has an
// Office Node Studio graph the packet walks it (Trigger → Agents → HTTP →
// Approval → Actions); otherwise the fixed pipeline runs. Both pause at
// DESK-04 pending approval at DESK-05. Guardrails fail with 409.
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
    const subject = typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : 'Intake request'
    const triggerKind = ['webhook', 'schedule', 'event', 'manual_test'].includes(String(body.triggerKind))
      ? (String(body.triggerKind) as 'webhook' | 'schedule' | 'event' | 'manual_test')
      : 'manual_test'
    const workflowId = typeof body.workflowId === 'string' && body.workflowId.trim() ? body.workflowId.trim() : null
    const workflowName = typeof body.workflowName === 'string' ? body.workflowName : undefined
    // Optional test data the steps read as $.trigger.field, and which trigger to start from.
    const rawPayload = body.payload
    if (rawPayload !== undefined && (typeof rawPayload !== 'object' || rawPayload === null || Array.isArray(rawPayload))) {
      return badRequest('payload must be a JSON object')
    }
    if (rawPayload && JSON.stringify(rawPayload).length > 100_000) return badRequest('payload is too large (100 KB max)')
    const triggerNodeId = typeof body.triggerNodeId === 'string' && body.triggerNodeId.trim() ? body.triggerNodeId.trim().slice(0, 80) : undefined
    try {
      // executeOfficeGraphRun falls back to the fixed pipeline internally
      // when the org has no usable graph.
      const run = await executeOfficeGraphRun(ctx.orgId, ctx.userId, { subject, triggerKind, workflowId, workflowName, payload: rawPayload as Record<string, unknown> | undefined, triggerNodeId })
      return ok({ run })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        const status = runErrorStatus(error)
        if (status === 500) return serverError(error.message)
        const response = NextResponse.json(
          { success: false, error: error.message, details: error.details },
          { status },
        )
        response.headers.set('Cache-Control', 'no-store, private')
        return response
      }
      return serverError('Failed to start the office run')
    }
  },
})
