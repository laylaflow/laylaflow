import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, badRequest, notFound, ok, verifyOrgAccess, rateLimited, serviceUnavailable, forbidden } from '@/lib/api-handler'
import { runNodeTest } from '@/services/node-test-runner'
import { checkRateLimit } from '@/services/rate-limiter'
import { parseNodeTestRequest } from '@/lib/node-test'
import { readBoundedRequestJson } from '@/services/http-utils'


/**
 * Run ONE node against stand-in upstream data. Stateless: nothing is saved and
 * no execution record is created. Only steps with no outside effect are
 * accepted (see testBlockReason), plus read-only app steps, which call the real
 * connector with the step's own connection (scoped to this workflow's project).
 *
 * When the request body's `triggerData` is empty AND the workflow has a
 * webhook trigger, the route automatically uses the most recent captured
 * webhook payload (from webhook_capture_snapshots) as the trigger data.
 * This closes the "pin webhook outputs" gap: the user no longer has to
 * re-trigger the webhook to test a downstream node — the most recent
 * real payload is used automatically.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    try {
      const limit = await checkRateLimit(`node-test:${ctx.userId}`, 30, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      // Fail closed — a node test can reach a paid model provider.
      return serviceUnavailable('Node test rate limiter unavailable')
    }
    const workflow = await verifyOrgAccess('workflows', params.id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, params.id))) return forbidden('This API token is not allowed to use this workflow')
    if (!workflow) return notFound('Workflow not found')

    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = parseNodeTestRequest(body)
    if (!parsed.ok) return badRequest(parsed.reason)
    const { node, outputs, triggerData } = parsed.value
    const outcome = await runNodeTest({
      workflow: { id: String(params.id), projectId: String(workflow.project_id), definition: workflow.definition },
      orgId: ctx.orgId, node, outputs, triggerData, signal: req.signal, correlationId: req.headers.get('x-request-id') ?? undefined,
    })
    if (outcome.kind === 'bad_request') return badRequest(outcome.message)
    if (outcome.kind === 'unavailable') return serviceUnavailable(outcome.message)
    return ok(outcome.body)
  },
})

export const POST = handlers.POST
