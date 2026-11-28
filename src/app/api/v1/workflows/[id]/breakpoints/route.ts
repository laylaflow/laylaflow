import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { getBreakpointNodeIds, toggleBreakpoint, stripBreakpoints } from '@/services/execution-breakpoints'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import type { WorkflowDefinition } from '@/lib/types'

/**
 * GET    /api/v1/workflows/{id}/breakpoints — list all breakpoint node IDs.
 * POST   /api/v1/workflows/{id}/breakpoints — toggle a breakpoint on a node.
 * DELETE /api/v1/workflows/{id}/breakpoints — clear all breakpoints.
 *
 * Breakpoints are stored in the workflow definition's node data:
 *   data.breakpoint = true
 *
 * They are a debugging feature — the publish gate strips them before
 * saving. The execution engine only pauses at breakpoints when the
 * run is in debug mode (triggerData.__laylaflow_debug = true).
 *
 * Member-and-above for GET; owner/admin for POST/DELETE.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const workflow = await verifyOrgAccess(TABLES.workflows, params.id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')
    const definition = workflow.definition as WorkflowDefinition | null
    if (!definition) return ok({ breakpoints: [] })
    return ok({ breakpoints: getBreakpointNodeIds(definition) })
  },

  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const workflow = await verifyOrgAccess(TABLES.workflows, params.id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 4 * 1024) } catch { return badRequest('Invalid JSON body') }
    const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
    if (!nodeId || nodeId.length > 100) return badRequest('nodeId is required and must be at most 100 characters')

    const definition = workflow.definition as WorkflowDefinition | null
    if (!definition) return serverError('Workflow definition is missing')
    const parsed = WorkflowDefinitionSchema.safeParse(definition)
    if (!parsed.success) return serverError('Workflow definition is invalid')

    const def = parsed.data as WorkflowDefinition
    const node = def.nodes.find(n => n.id === nodeId)
    if (!node) return notFound('Node not found in this workflow')

    // Toggle the breakpoint
    const updatedData = toggleBreakpoint(node.data)
    const updatedNodes = def.nodes.map(n => n.id === nodeId ? { ...n, data: updatedData } : n)
    const updatedDef = { ...def, nodes: updatedNodes }

    // Save the updated definition (breakpoints are part of the draft,
    // not the published version — the publish gate strips them).
    const { error } = await supabaseAdmin
      .from(TABLES.workflows)
      .update({ definition: updatedDef, updated_at: new Date().toISOString() })
      .eq('id', params.id)

    if (error) {
      log.error({ error, workflowId: params.id, nodeId }, 'Failed to toggle breakpoint')
      return serverError('Failed to toggle breakpoint')
    }

    const breakpointActive = updatedData.breakpoint === true
    log.info({ workflowId: params.id, nodeId, active: breakpointActive }, 'Breakpoint toggled')
    return ok({ nodeId, active: breakpointActive, breakpoints: getBreakpointNodeIds(updatedDef) })
  },

  async DELETE(_req, ctx, params) {
    const workflow = await verifyOrgAccess(TABLES.workflows, params.id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')

    const definition = workflow.definition as WorkflowDefinition | null
    if (!definition) return ok({ cleared: 0 })

    const stripped = stripBreakpoints(definition)
    const { error } = await supabaseAdmin
      .from(TABLES.workflows)
      .update({ definition: stripped, updated_at: new Date().toISOString() })
      .eq('id', params.id)

    if (error) return serverError('Failed to clear breakpoints')
    return ok({ cleared: getBreakpointNodeIds(definition).length, breakpoints: [] })
  },
})

export const { GET, POST, DELETE } = handlers
