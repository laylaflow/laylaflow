import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { listActivity } from '@/services/virtual-office/office-runs'

// GET /api/v1/virtual-office/activity — the live audit trail: desk events
// across runs, seatings, desk moves and archive queries (Office Activity).
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const limitParam = Number(new URL(req.url).searchParams.get('limit') || '100')
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 100
    try {
      const activity = await listActivity(ctx.orgId, limit)
      return ok({ activity })
    } catch {
      return serverError('Failed to load office activity')
    }
  },
})
