import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { syncOfficeWorkflowSchedules, validateOfficeWorkflowDefinition, type OfficeWorkflowSnapshot } from '@/services/virtual-office-runtime'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Publishing office workflows requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Request body must be an object')
    const expectedVersion = Number((body as Record<string, unknown>).expectedVersion)
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return badRequest('expectedVersion is required')

    const { data: workflow, error: lookupError } = await supabaseAdmin.from('virtual_office_workflows')
      .select('id,org_id,name,description,definition,version,status')
      .eq('id', params.workflowId).eq('org_id', ctx.orgId).maybeSingle()
    if (lookupError) {
      log.error({ error: lookupError, workflowId: params.workflowId }, 'Office workflow publish lookup failed')
      return serverError('Could not load office workflow')
    }
    if (!workflow) return notFound('Office workflow not found')
    if (Number(workflow.version) !== expectedVersion) return badRequest('Office workflow changed in another session. Reload before publishing.')

    const validation = validateOfficeWorkflowDefinition(workflow.definition as OfficeWorkflowSnapshot['definition'])
    if (!validation.isValid) return badRequest(validation.errors.join(' '))
    const nextWorkflow = { ...(workflow as unknown as OfficeWorkflowSnapshot), status: 'active' as const }
    try {
      await syncOfficeWorkflowSchedules(nextWorkflow)
    } catch (error) {
      log.error({ error, workflowId: workflow.id }, 'Office workflow schedule validation failed')
      return badRequest(error instanceof Error ? error.message : 'Office schedule configuration is invalid')
    }

    const { data, error } = await supabaseAdmin.from('virtual_office_workflows')
      .update({ status: 'active', updated_by: ctx.userId })
      .eq('id', params.workflowId).eq('org_id', ctx.orgId).eq('version', expectedVersion)
      .select('id,name,status,version,updated_at').maybeSingle()
    if (error || !data) {
      await syncOfficeWorkflowSchedules({ ...nextWorkflow, status: 'draft' }).catch(scheduleError => {
        log.error({ error: scheduleError, workflowId: workflow.id }, 'Could not disable schedules after publish race')
      })
      if (error) {
        log.error({ error, workflowId: workflow.id }, 'Office workflow publish failed')
        return serverError('Could not publish office workflow')
      }
      return badRequest('Office workflow changed in another session. Reload before publishing.')
    }
    return ok(data)
  },
})

export const { POST } = handlers
