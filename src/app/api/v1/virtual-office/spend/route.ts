import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { readOfficeSpendReport } from '@/services/virtual-office/office-spend'

// GET /api/v1/virtual-office/spend: what each AI Employee (and the desk it sits at) has cost this month
// against its limit, plus the last months. Read-only. The numbers come from the same per-employee counters
// the spending limits use, so this view and the limits can never disagree.
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    try {
      return ok(await readOfficeSpendReport(ctx.orgId))
    } catch {
      return serverError('Office spend could not be loaded')
    }
  },
})
