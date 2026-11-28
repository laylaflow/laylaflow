import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { enqueueOfficeWorkflowRun, OfficeRuntimeError, type OfficeWorkflowSnapshot } from '@/services/virtual-office-runtime'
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
    const eventNodeId = typeof record.eventNodeId === 'string' ? record.eventNodeId.trim() : ''
    const eventName = typeof record.eventName === 'string' ? record.eventName.trim() : ''
    const payload = record.payload ?? {}
    if (!workflowId || !eventNodeId || eventNodeId.length > 80 || !eventName || eventName.length > 120) {
      return badRequest('workflowId, eventNodeId and eventName are required')
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return badRequest('payload must be a JSON object')

    const { data: workflow, error } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id,org_id,name,description,definition,version,status')
      .eq('id', workflowId).eq('org_id', ctx.orgId).eq('status', 'active').maybeSingle()
    if (error) {
      log.error({ error, workflowId }, 'Office event workflow lookup failed')
      return serverError('Could not load office workflow')
    }
    if (!workflow) return notFound('Active office workflow not found')
    const nodes = (workflow.definition as { nodes?: Array<{ id?: string; type?: string; config?: Record<string, unknown> }> } | null)?.nodes || []
    const eventNode = nodes.find(node => node.id === eventNodeId && node.type === 'event_trigger')
    if (!eventNode || String(eventNode.config?.eventName || '').trim() !== eventName) {
      return badRequest('The selected node is not an Event Trigger configured for this event name')
    }
    try {
      const result = await enqueueOfficeWorkflowRun({
        workflow: workflow as unknown as OfficeWorkflowSnapshot,
        orgId: ctx.orgId,
        userId: ctx.userId,
        triggerType: 'event',
        triggerData: { eventName, payload, _officeTrigger: { nodeId: eventNodeId } },
        idempotencyKey: req.headers.get('idempotency-key'),
      })
      return ok(result, 202)
    } catch (error) {
      log.error({ error, workflowId, eventName }, 'Office event dispatch failed')
      if (error instanceof OfficeRuntimeError && (error.code === 'OFFICE_PAUSED' || error.code === 'OFFICE_WORKFLOW_BUSY')) return badRequest(error.message)
      return serverError(error instanceof Error ? error.message : 'Could not dispatch office event')
    }
  },
})
export const { POST } = handlers
