import { createHandlers, ok, serverError, badRequest, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { otherReviewerExists } from '@/services/mcp-reviewers'

const APPROVAL_STATUSES = new Set(['pending', 'approved', 'rejected', 'expired', 'cancelled'])

export const { GET } = createHandlers({
  async GET(req, ctx) {
    const canReviewAll = ctx.role === 'owner' || ctx.role === 'admin'
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'editor', 'member'])
    if (denied) return denied

    const status = new URL(req.url).searchParams.get('status')
    if (status && !APPROVAL_STATUSES.has(status)) return badRequest('Unsupported approval status')

    let query = supabaseAdmin
      .from(TABLES.human_approvals)
      .select('id,execution_id,node_id,status,message,request_data,requested_by,approver_id,self_approved,expires_at,resolved_at,created_at,updated_at')
      .eq('org_id', ctx.orgId)
      .order('created_at', { ascending: false })
      .limit(100)
    if (status) query = query.eq('status', status)

    const { data: approvals, error } = await query
    if (error) return serverError('Failed to fetch approvals')
    const visibleApprovals = canReviewAll ? (approvals || []) : (approvals || []).filter(row => {
      const requestData = row.request_data && typeof row.request_data === 'object' ? row.request_data as Record<string, unknown> : {}
      const handoff = requestData.manual_handoff && typeof requestData.manual_handoff === 'object' ? requestData.manual_handoff as Record<string, unknown> : {}
      return handoff.type === 'social'
    })
    if (!visibleApprovals.length) return ok([])

    const executionIds = [...new Set(visibleApprovals.map(row => String(row.execution_id)))]
    const { data: executions, error: executionError } = await supabaseAdmin
      .from(TABLES.executions)
      .select('id,workflow_id,project_id,created_at,triggered_by,status,current_node_id')
      .in('id', executionIds)
    if (executionError) return serverError('Failed to load approval execution details')

    const executionRows = executions || []
    const projectIds = [...new Set(executionRows.map(row => String(row.project_id)))]
    const workflowIds = [...new Set(executionRows.map(row => String(row.workflow_id)))]
    const projectsResult = projectIds.length
      ? await supabaseAdmin.from(TABLES.projects).select('id,name,org_id').eq('org_id', ctx.orgId).in('id', projectIds)
      : { data: [], error: null }
    const workflowsResult = workflowIds.length
      ? await supabaseAdmin.from(TABLES.workflows).select('id,name,project_id').in('id', workflowIds)
      : { data: [], error: null }
    if (projectsResult.error || workflowsResult.error) return serverError('Failed to load approval context')

    const projectMap = new Map<string, { id: string; name: string; org_id: string }>((projectsResult.data || []).map(row => [String(row.id), row] as const))
    const workflowMap = new Map<string, { id: string; name: string; project_id: string }>((workflowsResult.data || []).map(row => [String(row.id), row] as const))
    const executionMap = new Map<string, { id: string; projectId: string; projectName: string; workflowName: string; createdAt: string; triggeredBy: string; executionStatus: string; currentNodeId: string | null }>(executionRows
      .filter(row => projectMap.has(String(row.project_id)))
      .map(row => {
        const project = projectMap.get(String(row.project_id))!
        const workflow = workflowMap.get(String(row.workflow_id))
        return [String(row.id), {
          id: String(row.id),
          projectId: String(row.project_id),
          projectName: String(project.name || 'Project'),
          workflowName: workflow && String(workflow.project_id) === String(row.project_id) ? String(workflow.name || 'Workflow') : 'Workflow',
          createdAt: String(row.created_at),
          triggeredBy: String(row.triggered_by || 'manual'),
          executionStatus: String(row.status),
          currentNodeId: row.current_node_id ? String(row.current_node_id) : null,
        }] as const
      }))

    // Hints for the screen only (the server enforces the rule): which waiting approvals the caller
    // started, and whether they are the only reviewer, in which case they may approve them.
    const startedByYou = visibleApprovals.some(row => row.status === 'pending' && row.requested_by && String(row.requested_by) === ctx.userId)
    let soleReviewer = false
    if (startedByYou) {
      try { soleReviewer = !(await otherReviewerExists(ctx.orgId, ctx.userId)) } catch { return serverError('Failed to check reviewers') }
    }

    return ok(visibleApprovals
      .filter(row => executionMap.has(String(row.execution_id)))
      .map(row => ({ ...row, requestedByYou: Boolean(row.requested_by && String(row.requested_by) === ctx.userId), soleReviewer, execution: executionMap.get(String(row.execution_id)) })))
  },
})
