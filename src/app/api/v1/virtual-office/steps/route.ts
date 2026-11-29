import { badRequest, createHandlers, ok, serverError } from '@/lib/api-handler'
import { listDeskSteps, listRunSteps } from '@/services/virtual-office/office-node-engine'

// GET /api/v1/virtual-office/steps?runId=… — the RunStepTrace for one run.
// GET /api/v1/virtual-office/steps?deskCode=DESK-02&limit=20 — recent steps
// at one desk (Desk Inspector "run step logs").
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const params = new URL(req.url).searchParams
    const runId = params.get('runId') || ''
    const deskCode = params.get('deskCode') || ''
    const limitParam = Number(params.get('limit') || '50')
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 50
    if (!runId && !deskCode) return badRequest('Pass runId or deskCode to list run steps')
    try {
      const steps = runId ? await listRunSteps(ctx.orgId, runId, limit) : await listDeskSteps(ctx.orgId, deskCode, limit)
      return ok({ steps })
    } catch {
      return serverError('Failed to load the run steps')
    }
  },
})
