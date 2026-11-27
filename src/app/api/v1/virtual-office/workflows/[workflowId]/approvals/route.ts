import { createHandlers, ok, serverError, notFound, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const log = requestLogger(req, ctx)

    const { data: workflow, error: workflowError } = await supabaseAdmin
      .from('virtual_office_workflows')
      .select('id')
      .eq('id', params.workflowId)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (workflowError) {
      log.error({ error: workflowError, workflowId: params.workflowId }, 'Office approval workflow lookup failed')
      return serverError('Could not load office approvals')
    }
    if (!workflow) return notFound('Office workflow not found')

    const { data: pending, error: pendingError } = await supabaseAdmin
      .from('virtual_office_approvals')
      .select('id,run_id,node_id,title,message,status,requested_by,created_at')
      .eq('org_id', ctx.orgId)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(100)
    if (pendingError) {
      log.error({ error: pendingError, workflowId: params.workflowId }, 'Office approval inbox lookup failed')
      return serverError('Could not load office approvals')
    }

    const runIds = [...new Set((pending || []).map(item => String(item.run_id)))]
    if (runIds.length === 0) return ok({ items: [] })

    const { data: workflowRuns, error: runsError } = await supabaseAdmin
      .from('virtual_office_runs')
      .select('id')
      .eq('org_id', ctx.orgId)
      .eq('workflow_id', params.workflowId)
      .in('id', runIds)
    if (runsError) {
      log.error({ error: runsError, workflowId: params.workflowId }, 'Office approval run scope lookup failed')
      return serverError('Could not load office approvals')
    }

    const allowedRunIds = new Set((workflowRuns || []).map(run => String(run.id)))
    return ok({ items: (pending || []).filter(item => allowedRunIds.has(String(item.run_id))) })
  },
})

export const { GET } = handlers
