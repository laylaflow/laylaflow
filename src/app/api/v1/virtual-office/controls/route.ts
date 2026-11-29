import { badRequest, createHandlers, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { OfficeDeskError, updateOfficeControls } from '@/services/virtual-office/desk-assignment'

// PATCH /api/v1/virtual-office/controls — pause/resume the whole office and
// set the max runs per workflow (24h). Shown in the top status bar.
export const { PATCH } = createHandlers({
  async PATCH(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: Record<string, unknown>
    try {
      body = (await req.json()) as Record<string, unknown>
    } catch {
      return badRequest('Invalid JSON body')
    }
    const patch: { paused?: boolean; maxRunsPerWorkflow?: number } = {}
    if (typeof body.paused === 'boolean') patch.paused = body.paused
    if (typeof body.maxRunsPerWorkflow === 'number' && Number.isFinite(body.maxRunsPerWorkflow)) {
      patch.maxRunsPerWorkflow = body.maxRunsPerWorkflow
    }
    if (!('paused' in patch) && !('maxRunsPerWorkflow' in patch)) {
      return badRequest('Nothing to update: send paused or maxRunsPerWorkflow')
    }
    try {
      const controls = await updateOfficeControls(ctx.orgId, ctx.userId, patch)
      return ok({ controls })
    } catch (error) {
      if (error instanceof OfficeDeskError) {
        if (error.code === 'invalid') return badRequest(error.message)
        return serverError(error.message)
      }
      return serverError('Failed to save the office controls')
    }
  },
})
