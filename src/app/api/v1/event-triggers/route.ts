import { createHandlers, ok, serverError } from '@/lib/api-handler'
import { listEventTriggerStatus } from '@/services/event-trigger-status'

// Read-only, org-scoped status for event triggers (polling). There is no
// write surface here on purpose: trigger rows are provisioned exclusively by
// the validate-time sync from event_trigger nodes.
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const workflowId = req.nextUrl.searchParams.get('workflowId') || undefined
    const nodeId = req.nextUrl.searchParams.get('nodeId') || undefined
    const result = await listEventTriggerStatus(ctx.orgId, {
      ...(workflowId ? { workflowId } : {}),
      ...(nodeId ? { nodeId } : {}),
    })
    if ('error' in result) return serverError(result.error)
    return ok(result.rows)
  },
})
