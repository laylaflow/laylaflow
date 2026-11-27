import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { enqueueOfficeWorkflowRun, type OfficeWorkflowSnapshot } from '@/services/virtual-office-runtime'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Office event dispatch requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 256 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Request body must be an object')
    const record = body as Record<string, unknown>
    const workflowId = typeof record.workflowId === 'string' ? record.workflowId : ''
    const eventName = typeof record.eventName === 'string' ? record.eventName.trim() : ''
    const payload = record.payload ?? {}
    if (!workflowId || !eventName || eventName.length > 120) return badRequest('workflowId and eventName are required')
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return badRequest('payload must be a JSON object')

    const { data: workflow, error } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id,org_id,name,description,definition,version,status')
      .eq('id', workflowId).eq('org_id', ctx.orgId).eq('status', 'active').maybeSingle()
    if (error) {
      log.error({ error, workflowId }, 'Office event workflow lookup failed')
      return serverError('Could not load office workflow')
    }
    if (!workflow) return notFound('Active office workflow not found')
    const nodes = (workflow.definition as { nodes?: Array<{ type?: string; config?: Record<string, unknown> }> } | null)?.nodes || []
    if (!nodes.some(node => node.type === 'event_trigger' && node.config?.eventName === eventName)) {
      return badRequest('The active office workflow has no matching Event Trigger node')
    }
    try {
      const result = await enqueueOfficeWorkflowRun({
        workflow: workflow as unknown as OfficeWorkflowSnapshot,
        orgId: ctx.orgId,
        userId: ctx.userId,
        triggerType: 'event',
        triggerData: { eventName, payload },
        idempotencyKey: req.headers.get('idempotency-key'),
      })
      return ok(result, 202)
    } catch (error) {
      log.error({ error, workflowId, eventName }, 'Office event dispatch failed')
      return serverError(error instanceof Error ? error.message : 'Could not dispatch office event')
    }
  },
})
export const { POST } = handlers
