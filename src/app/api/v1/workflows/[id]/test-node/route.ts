import { createHandlers, badRequest, notFound, ok, verifyOrgAccess, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { executeNode } from '@/services/execution-engine'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { checkRateLimit } from '@/services/rate-limiter'
import { redactSensitive, sanitizeErrorMessage } from '@/lib/redaction'
import { parseNodeTestRequest, testBlockReason, withoutPinned } from '@/lib/node-test'

const TEST_TIMEOUT_MS = 15_000

/**
 * Run ONE node against stand-in upstream data. Stateless: nothing is saved and
 * no execution record is created. Only steps with no outside effect are
 * accepted (see testBlockReason), and no credentials are supplied.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const limit = await checkRateLimit(`node-test:${ctx.userId}`, 30, 60_000).catch(() => null)
    if (!limit) return serviceUnavailable('Node test rate limiter unavailable')
    if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    const workflow = await verifyOrgAccess('workflows', params.id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = parseNodeTestRequest(body)
    if (!parsed.ok) return badRequest(parsed.reason)
    const { node, outputs, triggerData } = parsed.value

    const blocked = testBlockReason(node)
    if (blocked) return badRequest(blocked)

    let context: Record<string, unknown> = { triggerData }
    for (const [id, output] of Object.entries(outputs)) context = mergeWorkflowNodeOutput(context, id, output)

    // The engine resolves {{ }} templates in a node's settings before running it; do the same.
    const resolved = { ...node, data: resolveWorkflowTemplates(withoutPinned(node.data), context) }
    const result = await executeNode(resolved, context, undefined, TEST_TIMEOUT_MS)
    return ok({
      status: result.error ? 'error' : 'success',
      output: redactSensitive(result.output),
      error: result.error ? { message: sanitizeErrorMessage(result.error.message), code: result.error.code } : null,
      durationMs: result.durationMs,
    })
  },
})

export const POST = handlers.POST
