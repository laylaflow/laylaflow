import { createHandlers, ok, notFound, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const log = requestLogger(_req, ctx)
    let runQuery = supabaseAdmin.from('virtual_office_runs')
      .select('id,org_id,workflow_id,workflow_version,trigger_type,trigger_data,status,current_node_id,output,error_code,error_message,attempt,created_by,started_at,finished_at,created_at')
      .eq('id', params.runId).eq('org_id', ctx.orgId)
    if (ctx.role !== 'owner' && ctx.role !== 'admin') runQuery = runQuery.eq('created_by', ctx.userId)
    const { data: run, error } = await runQuery.maybeSingle()
    if (error) {
      log.error({ error, runId: params.runId }, 'Virtual Office run detail lookup failed')
      return serverError('Could not load office run')
    }
    if (!run) return notFound('Office run not found')
    const { data: steps, error: stepsError } = await supabaseAdmin.from('virtual_office_run_steps')
      .select('node_id,node_type,position,status,input,output,error_code,error_message,started_at,finished_at')
      .eq('run_id', params.runId).eq('org_id', ctx.orgId).order('position', { ascending: true })
    if (stepsError) {
      log.error({ error: stepsError, runId: params.runId }, 'Virtual Office run step history lookup failed')
      return serverError('Could not load office node history')
    }
    return ok({ run, steps: steps ?? [] })
  },
})
export const { GET } = handlers
