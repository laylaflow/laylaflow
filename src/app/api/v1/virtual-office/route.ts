import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { loadOfficeSnapshot } from '@/services/virtual-office/floor-store'

// GET /api/v1/virtual-office — the whole office snapshot: rooms, desks,
// AI Employees, archive stations, runs, activity, controls, counters and
// guardrail warnings. Seeds the pre-built floor on first load.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      const { snapshot, floorIssue } = await loadOfficeSnapshot(ctx.orgId, ctx.userId)
      return ok({ ...snapshot, agentDesksIssue: floorIssue })
    } catch {
      return serverError('Failed to load the office floor')
    }
  },
})
