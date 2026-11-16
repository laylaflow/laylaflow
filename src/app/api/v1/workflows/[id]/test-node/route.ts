import { createHandlers, badRequest, notFound, ok, verifyOrgAccess, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { executeNode } from '@/services/execution-engine'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { itemContext, readForEachSetting, withoutForEach } from '@/services/for-each'
import { checkRateLimit } from '@/services/rate-limiter'
import { redactSensitive, sanitizeErrorMessage } from '@/lib/redaction'
import { parseNodeTestRequest, testBlockReason, withoutPinned } from '@/lib/node-test'
import { readBoundedRequestJson } from '@/services/http-utils'

const TEST_TIMEOUT_MS = 15_000

/**
 * Run ONE node against stand-in upstream data. Stateless: nothing is saved and
 * no execution record is created. Only steps with no outside effect are
 * accepted (see testBlockReason), and no credentials are supplied.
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
    if (!workflow) return notFound('Workflow not found')

    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = parseNodeTestRequest(body)
    if (!parsed.ok) return badRequest(parsed.reason)
    const { node, outputs, triggerData } = parsed.value

    const blocked = testBlockReason(node)
    if (blocked) return badRequest(blocked)

    let context: Record<string, unknown> = { triggerData }
    for (const [id, output] of Object.entries(outputs)) context = mergeWorkflowNodeOutput(context, id, output)

    // The engine resolves {{ }} templates in a node's settings before running it; do the same.
    // A step set to run once per item is tested on the first item only.
    let runContext = context
    let nodeData = withoutPinned(node.data)
    const loop = readForEachSetting(nodeData, node.type)
    if (loop) {
      const items = resolveWorkflowTemplates(loop.source, context)
      if (!Array.isArray(items) || items.length === 0) return badRequest('This step runs once per item, but its list is empty or missing. Test an earlier step first so its list exists.')
      runContext = itemContext(context, items[0], 0, items.length)
      nodeData = withoutForEach(nodeData)
    }
    const resolved = { ...node, data: resolveWorkflowTemplates(nodeData, runContext) }
    const result = await executeNode(resolved, runContext, undefined, TEST_TIMEOUT_MS)
    return ok({
      ...(loop ? { note: 'Tested with the first item only.' } : {}),
      status: result.error ? 'error' : 'success',
      output: redactSensitive(result.output),
      error: result.error ? { message: sanitizeErrorMessage(result.error.message), code: result.error.code } : null,
      durationMs: result.durationMs,
    })
  },
})

export const POST = handlers.POST
