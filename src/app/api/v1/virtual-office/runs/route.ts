import { NextResponse } from 'next/server'
import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OfficeRunError, listRuns, startOfficeRun } from '@/services/virtual-office/office-runs'

function runErrorStatus(error: OfficeRunError): number {
  if (error.code === 'paused' || error.code === 'run_cap' || error.code === 'guardrail') return 409
  if (error.code === 'not_found') return 404
  if (error.code === 'invalid') return 400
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

// POST /api/v1/virtual-office/runs — start a run: the packet walks
// DESK-01 → DESK-02 → DESK-03 and pauses at DESK-04 pending approval at
// DESK-05. Guardrails (open seats, paused office, run cap) fail with 409.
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
    try {
      const run = await startOfficeRun(ctx.orgId, ctx.userId, { subject, triggerKind, workflowId, workflowName })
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
