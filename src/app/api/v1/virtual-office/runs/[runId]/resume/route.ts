import { NextResponse } from 'next/server'
import { badRequest, createHandlers, forbidden, notFound, ok, serverError } from '@/lib/api-handler'
import { OfficeRunError } from '@/services/virtual-office/office-runs'
import { resumeInterruptedOfficeRun } from '@/services/virtual-office/office-node-engine'
import { RESUME_CONFIRM_CODE } from '@/services/virtual-office/office-resume-safety'
import { readBoundedOptionalRequestJson } from '@/services/http-utils'

// POST /api/v1/virtual-office/runs/[runId]/resume — run a run again from the step a restart stopped.
// A step that only thinks resumes straight away; a step that reaches an outside app answers 409 with
// code CONFIRM_RESUME until the caller sends { confirmed: true }. Owners and admins only, because
// resuming can send something to an outside app.
export const { POST } = createHandlers({
  maxBodyBytes: 4 * 1024,
  async POST(req, ctx, params) {
    const runId = String(params.runId || '')
    if (!runId) return badRequest('runId is required')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only owners and admins can resume a run.')

    let body: Record<string, unknown>
    try {
      body = await readBoundedOptionalRequestJson(req, 4 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    try {
      const run = await resumeInterruptedOfficeRun(ctx.orgId, ctx.userId, runId, { confirmed: body.confirmed === true })
      return ok({ run })
    } catch (error) {
      if (error instanceof OfficeRunError) {
        if (error.code === 'not_found') return notFound(error.message)
        if (error.code === 'confirm_required') return NextResponse.json({ success: false, error: error.message, code: RESUME_CONFIRM_CODE }, { status: 409 })
        if (error.code === 'conflict' || error.code === 'invalid') return NextResponse.json({ success: false, error: error.message }, { status: 409 })
        return serverError(error.message)
      }
      return serverError('The run could not be resumed')
    }
  },
})
