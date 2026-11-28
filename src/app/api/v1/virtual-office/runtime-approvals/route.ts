import { createHandlers, ok, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

const handlers = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const limit = Number(url.searchParams.get('limit') ?? 100)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return badRequest('limit must be between 1 and 100')
    }

    const { data: approvals, error } = await supabaseAdmin.from('virtual_office_approvals')
      .select('id,run_id,node_id,title,message,status,requested_by,expires_at,created_at')
      .eq('org_id', ctx.orgId)
      .eq('status', 'pending')
      // An approval past its TTL must not be offered for review between
      // worker sweeps: the runtime RPC is the final authority, but the inbox
      // should never advertise a decision it is about to lose.
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order('created_at', { ascending: true })
      .limit(limit)
    if (error) {
      log.error({ error }, 'Virtual Office runtime approval inbox lookup failed')
      return serverError('Could not load pending workflow approvals')
    }
    if (!approvals?.length) return ok({ items: [], count: 0 })

    const runIds = [...new Set(approvals.map(item => String(item.run_id)))]
    const { data: runs, error: runError } = await supabaseAdmin.from('virtual_office_runs')
      .select('id,workflow_id,status,trigger_type,created_at')
      .eq('org_id', ctx.orgId)
      .in('id', runIds)
    if (runError) {
      log.error({ error: runError }, 'Virtual Office approval run lookup failed')
      return serverError('Could not load approval run context')
    }
    const runById = new Map((runs || []).map(run => [String(run.id), run]))
    const workflowIds = [...new Set((runs || []).map(run => String(run.workflow_id)))]
    const { data: workflows, error: workflowError } = workflowIds.length
      ? await supabaseAdmin.from('virtual_office_workflows').select('id,name').eq('org_id', ctx.orgId).in('id', workflowIds)
      : { data: [], error: null }
    if (workflowError) {
      log.error({ error: workflowError }, 'Virtual Office approval workflow lookup failed')
      return serverError('Could not load approval workflow context')
    }
    const workflowNames = new Map((workflows || []).map(item => [String(item.id), String(item.name)]))
    const items = approvals.flatMap(approval => {
      const run = runById.get(String(approval.run_id))
      // Ignore orphaned approvals and approvals whose parent run has already
      // moved out of the approval checkpoint. The resolution RPC remains the
      // final concurrency authority when the manager clicks Approve/Reject.
      if (!run || run.status !== 'waiting_approval') return []
      return [{
        id: String(approval.id),
        runId: String(approval.run_id),
        nodeId: String(approval.node_id),
        title: String(approval.title),
        message: String(approval.message || ''),
        status: String(approval.status),
        createdAt: String(approval.created_at),
        expiresAt: approval.expires_at ? String(approval.expires_at) : null,
        workflowId: String(run.workflow_id),
        workflowName: workflowNames.get(String(run.workflow_id)) || 'Office workflow',
        triggerType: String(run.trigger_type),
      }]
    })
    return ok({ items, count: items.length })
  },
})
export const { GET } = handlers
