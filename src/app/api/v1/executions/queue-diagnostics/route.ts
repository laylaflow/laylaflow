import { createHandlers, ok, forbidden, getOrgProjectIds } from '@/lib/api-handler'
import { collectQueueDiagnostics } from '@/services/queue-diagnostics'

/**
 * Queue and worker operational diagnostics (Phase 2 work package 2.4):
 * a read-only, org-scoped aggregate over existing executions columns —
 * status counts, pending backlog pressure (oldest age, ceiling deferrals,
 * republish/dead-letter proximity), running heartbeat freshness and
 * dead-letter totals by reason code. Counts, codes and timestamps only:
 * no trigger payloads, no error contents, no secrets. This endpoint never
 * mutates queue state; it complements the dead-letters listing endpoint.
 *
 * Optional `?project_id=` narrows the snapshot to a single project after
 * the organization scope check; a project outside the caller's
 * organization is rejected.
 */
const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const projectIds = await getOrgProjectIds(ctx.orgId)
    const requestedProject = req.nextUrl.searchParams.get('project_id')
    if (requestedProject) {
      if (!projectIds.includes(requestedProject)) return forbidden('Project is outside this organization')
      return ok(await collectQueueDiagnostics([requestedProject]))
    }
    return ok(await collectQueueDiagnostics(projectIds))
  },
})

export const { GET } = handlers
