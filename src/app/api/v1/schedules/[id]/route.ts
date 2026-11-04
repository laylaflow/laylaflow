import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateScheduleSchema } from '@/lib/validations'
import { nextCronOccurrence } from '@/services/cron'

export const { PATCH, DELETE } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner','admin'])
    if (denied) return denied
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(UpdateScheduleSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    let nextRunAt: string | null = null
    if (parsed.data.enabled) {
      const { data: existing, error: lookupError } = await supabaseAdmin.from(TABLES.workflow_schedules).select('workflow_id').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
      if (lookupError) return serverError('Failed to validate schedule workflow')
      if (!existing) return notFound('Schedule not found')
      const projects = await getOrgProjectIds(ctx.orgId)
      const { data: workflow, error: workflowError } = await supabaseAdmin.from(TABLES.workflows).select('project_id,is_active,is_valid').eq('id', existing.workflow_id).maybeSingle()
      if (workflowError) return serverError('Failed to validate schedule workflow')
      if (!workflow || !projects.includes(workflow.project_id as string)) return notFound('Schedule workflow not found')
      if (workflow.is_active !== true || workflow.is_valid !== true) return badRequest('Schedules can only be enabled for active, valid workflows.')
      try { nextRunAt = nextCronOccurrence(parsed.data.cron, parsed.data.timezone).toISOString() } catch { return badRequest('Invalid cron expression or timezone') }
    }
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules).update({ ...parsed.data, next_run_at: nextRunAt }).eq('id', params.id).eq('org_id', ctx.orgId).select('id,workflow_id,cron,timezone,enabled,next_run_at,last_run_at,created_at,updated_at').maybeSingle()
    if (error) return serverError('Failed to update schedule')
    if (!data) return notFound('Schedule not found')
    return ok(data)
  },
  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner','admin'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules).delete().eq('id', params.id).eq('org_id', ctx.orgId).select('id').maybeSingle()
    if (error) return serverError('Failed to delete schedule')
    if (!data) return notFound('Schedule not found')
    return ok(data)
  },
})
