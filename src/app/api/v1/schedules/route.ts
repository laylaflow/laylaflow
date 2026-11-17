import crypto from 'node:crypto'
import { createHandlers, ok, created, badRequest, serverError, requireOrgRole, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateScheduleSchema } from '@/lib/validations'
import { nextCronOccurrence } from '@/services/cron'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules).select('id,workflow_id,cron,timezone,enabled,missed_run_policy,overlap_policy,next_run_at,last_run_at,created_at,updated_at').eq('org_id', ctx.orgId).order('created_at', { ascending: false })
    if (error) return serverError('Failed to fetch schedules')
    return ok(data || [])
  },
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner','admin'])
    if (denied) return denied
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(CreateScheduleSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const projects = await getOrgProjectIds(ctx.orgId)
    const { data: wf } = await supabaseAdmin.from(TABLES.workflows).select('id,project_id,is_active,is_valid').eq('id', parsed.data.workflowId).maybeSingle()
    if (!wf || !projects.includes(wf.project_id as string)) return badRequest('Workflow not found in organization')
    if (wf.is_active !== true || wf.is_valid !== true) return badRequest('Schedules require an active, valid workflow. Validate and activate the workflow first.')
    let nextRunAt: string
    try { nextRunAt = nextCronOccurrence(parsed.data.cron, parsed.data.timezone).toISOString() } catch { return badRequest('Invalid cron expression or timezone') }
    const id = `sch-${crypto.randomUUID()}`
    // Schedule policies are optional; omitted values fall back to the database
    // column defaults (0109_schedule_policies.sql), which preserve the
    // pre-existing run_latest/allow behavior.
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules).upsert({
      id, org_id: ctx.orgId, workflow_id: parsed.data.workflowId, cron: parsed.data.cron, timezone: parsed.data.timezone, enabled: parsed.data.enabled, next_run_at: nextRunAt, created_by: ctx.userId,
      ...(parsed.data.missedRunPolicy ? { missed_run_policy: parsed.data.missedRunPolicy } : {}),
      ...(parsed.data.overlapPolicy ? { overlap_policy: parsed.data.overlapPolicy } : {}),
    }, { onConflict: 'workflow_id' }).select('id,workflow_id,cron,timezone,enabled,missed_run_policy,overlap_policy,next_run_at,last_run_at,created_at,updated_at').single()
    if (error || !data) return serverError('Failed to save schedule')
    return created(data)
  },
})
