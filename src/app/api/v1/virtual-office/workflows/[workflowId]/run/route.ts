import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { enqueueOfficeWorkflowRun, OfficeRuntimeError, validateOfficeWorkflowDefinition, type OfficeWorkflowSnapshot } from '@/services/virtual-office-runtime'
import logger from '@/lib/logger'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    if (ctx.apiTokenId) return forbidden('Office workflow runs require an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown = {}
    try { body = await readBoundedRequestJson(req, 256 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Request body must be an object')
    const requestBody = body as Record<string, unknown>
    const triggerNodeId = typeof requestBody.triggerNodeId === 'string' ? requestBody.triggerNodeId.trim() : ''
    const triggerData = requestBody.triggerData ?? {}
    if (!triggerNodeId || triggerNodeId.length > 80) return badRequest('triggerNodeId is required and must be at most 80 characters')
    if (!triggerData || typeof triggerData !== 'object' || Array.isArray(triggerData)) return badRequest('triggerData must be a JSON object')

    const { data: workflow, error } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id,org_id,name,description,definition,version,status')
      .eq('id', params.workflowId).eq('org_id', ctx.orgId).maybeSingle()
    if (error) {
      logger.error({ error, workflowId: params.workflowId, orgId: ctx.orgId }, 'Office workflow lookup failed before manual run')
      return serverError('Could not load office workflow')
    }
    if (!workflow) return notFound('Office workflow not found')
    if (workflow.status === 'archived') return badRequest('Archived office workflows cannot be run')

    const definition = workflow.definition as OfficeWorkflowSnapshot['definition']
    const manualTriggerNode = definition.nodes.find(node => node.id === triggerNodeId && node.type === 'manual_trigger')
    if (!manualTriggerNode) return badRequest('The selected node is not a Manual Trigger in this office workflow.')
    const validation = validateOfficeWorkflowDefinition(definition)
    if (!validation.isValid) return badRequest(validation.errors.join(' '))

    const roleIds = [...new Set(definition.nodes
      .filter(node => ['ai_agent', 'ai_assistant', 'classifier'].includes(node.type))
      .map(node => typeof node.config?.roleId === 'string' ? node.config.roleId.trim() : '')
      .filter(Boolean))]
    if (definition.nodes.some(node => ['ai_agent', 'ai_assistant', 'classifier'].includes(node.type) && !roleIds.includes(String(node.config?.roleId || '')))) {
      return badRequest('Every AI Employee node must select an active Office Agent role.')
    }
    if (roleIds.length > 0) {
      const { data: roles, error: rolesError } = await supabaseAdmin.from('office_agent_roles')
        .select('id').eq('org_id', ctx.orgId).eq('status', 'active').in('id', roleIds)
      if (rolesError) {
        logger.error({ error: rolesError, workflowId: workflow.id }, 'Office Agent role validation failed before run')
        return serverError('Could not validate Office Agent roles')
      }
      const activeRoleIds = new Set((roles || []).map(role => String(role.id)))
      if (roleIds.some(roleId => !activeRoleIds.has(roleId))) {
        return badRequest('An AI Employee node refers to a missing or disabled Office Agent role.')
      }
    }

    try {
      const result = await enqueueOfficeWorkflowRun({
        workflow: workflow as unknown as OfficeWorkflowSnapshot,
        orgId: ctx.orgId,
        userId: ctx.userId,
        triggerType: 'manual',
        triggerData: { ...(triggerData as Record<string, unknown>), _officeTrigger: { nodeId: triggerNodeId } },
        idempotencyKey: req.headers.get('idempotency-key'),
      })
      return ok(result, 202)
    } catch (error) {
      if (error instanceof OfficeRuntimeError) {
        if (error.code === 'IDEMPOTENCY_CONFLICT' || error.code === 'OFFICE_PAUSED' || error.code === 'OFFICE_WORKFLOW_BUSY') return badRequest(error.message)
        if (error.code === 'PAYLOAD_TOO_LARGE' || error.code.startsWith('INVALID_')) return badRequest(error.message)
        return serverError(error.message)
      }
      logger.error({ error, workflowId: params.workflowId, orgId: ctx.orgId }, 'Office workflow run submission failed')
      return serverError('Could not queue office workflow run')
    }
  },
})

export const { POST } = handlers
