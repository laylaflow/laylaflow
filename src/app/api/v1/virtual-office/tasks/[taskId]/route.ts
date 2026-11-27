import { z } from 'zod'
import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const UpdateTaskSchema = z.object({
  status: z.enum(['in_progress', 'completed', 'cancelled']),
  result: z.string().max(8000).optional(),
}).strict()

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    if (ctx.apiTokenId) return forbidden('Assigned office tasks require an interactive user session')
    const log = requestLogger(req, ctx)
    let body: unknown
    try { body = await readBoundedRequestJson(req, 16 * 1024) }
    catch { return badRequest('Invalid or oversized task update') }
    const parsed = UpdateTaskSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? 'Invalid task update')

    const { data: task, error: lookupError } = await supabaseAdmin.from('virtual_office_tasks')
      .select('id,assignee_user_id,status')
      .eq('id', params.taskId).eq('org_id', ctx.orgId).maybeSingle()
    if (lookupError) {
      log.error({ error: lookupError, taskId: params.taskId }, 'Virtual Office task lookup failed')
      return serverError('Could not load assigned office task')
    }
    if (!task) return notFound('Assigned office task not found')
    const isManager = ctx.role === 'owner' || ctx.role === 'admin'
    if (!isManager && String(task.assignee_user_id) !== ctx.userId) return forbidden('You can only update tasks assigned to you')
    if (parsed.data.status === 'cancelled' && !isManager) return forbidden('Only an office owner or administrator can cancel an assigned task')
    if (task.status === 'completed' || task.status === 'cancelled') return badRequest('Completed or cancelled tasks cannot be changed')
    if (task.status === 'in_progress' && parsed.data.status === 'in_progress') return ok({ id: task.id, status: task.status, unchanged: true })

    const completedAt = parsed.data.status === 'completed' ? new Date().toISOString() : null
    const patch: Record<string, unknown> = {
      status: parsed.data.status,
      updated_at: new Date().toISOString(),
      ...(parsed.data.result !== undefined ? { result: parsed.data.result.trim() || null } : {}),
      ...(completedAt ? { completed_at: completedAt } : {}),
    }
    const { data: updated, error: updateError } = await supabaseAdmin.from('virtual_office_tasks')
      .update(patch)
      .eq('id', params.taskId).eq('org_id', ctx.orgId).eq('status', task.status)
      .select('id,status,result,completed_at,updated_at')
      .maybeSingle()
    if (updateError) {
      log.error({ error: updateError, taskId: params.taskId }, 'Virtual Office task update failed')
      return serverError('Could not update assigned office task')
    }
    if (!updated) return badRequest('This task changed in another session. Refresh before trying again.')
    return ok(updated)
  },
})

export const { PATCH } = handlers
