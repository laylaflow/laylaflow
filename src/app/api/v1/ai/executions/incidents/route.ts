import { createHandlers, ok, badRequest, forbidden, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'

export const { GET } = createHandlers({
  async GET(req, ctx) {
    const url = new URL(req.url)
    const executionId = url.searchParams.get('executionId')?.trim() || ''
    const status = url.searchParams.get('status')?.trim() || ''
    const allowedStatuses = new Set(['diagnosed','pending_review','approved','rejected','applied','stale','expired'])
    if (executionId.length > 200) return badRequest('executionId is invalid')
    if (status && !allowedStatuses.has(status)) return badRequest('Unsupported incident status')
    if (executionId) {
      const execution = await verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)
      if (!execution) return forbidden('Execution not found in your organization')
    }

    const { error: expiryError } = await supabaseAdmin.rpc('expire_execution_ai_incidents', { p_org_id: ctx.orgId })
    if (expiryError) return serverError('Could not reconcile expired repair proposals')

    let query = supabaseAdmin.from('execution_ai_incidents')
      .select('id,project_id,workflow_id,execution_id,diagnosis,proposal_diff,proposal_sha256,base_workflow_version,status,reviewed_by,self_approved,review_note,reviewed_at,applied_by,applied_version,created_at,outcome_status,outcome_execution_id,outcome_recorded_at')
      .eq('org_id', ctx.orgId).order('created_at', { ascending: false }).limit(executionId ? 20 : 100)
    if (executionId) query = query.eq('execution_id', executionId)
    // Keep the same visibility boundary for execution-scoped history as for
    // the dashboard feed; knowing another execution UUID must not expose a
    // teammate's private diagnostic evidence to a non-reviewer.
    if (ctx.role !== 'owner' && ctx.role !== 'admin') query = query.eq('requested_by', ctx.userId)
    if (status) query = query.eq('status', status)
    const { data: rows, error } = await query
    if (error) return serverError('Could not load execution incident history')

    const incidents = rows || []
    const ids = incidents.map(row => String(row.id))
    const workflowIds = [...new Set(incidents.map(row => String(row.workflow_id)))]
    const projectIds = [...new Set(incidents.map(row => String(row.project_id)))]
    const executionIds = [...new Set(incidents.map(row => String(row.execution_id)))]
    let workflowRows: Array<{ id: string; name: string | null }> = []
    if (workflowIds.length) {
      const { data: workflows, error: workflowError } = await supabaseAdmin.from(TABLES.workflows)
        .select('id,name,project_id').in('id', workflowIds).in('project_id', projectIds)
      if (workflowError) return serverError('Could not load incident workflow context')
      workflowRows = (workflows || []).map(row => ({ id: String(row.id), name: row.name ? String(row.name) : null }))
    }
    let executionRows: Array<{ id: string; status: string }> = []
    if (executionIds.length) {
      const { data: executions, error: executionError } = await supabaseAdmin.from(TABLES.executions)
        .select('id,status').in('id', executionIds)
      if (executionError) return serverError('Could not load incident execution context')
      executionRows = (executions || []).map(row => ({ id: String(row.id), status: String(row.status || 'unknown') }))
    }
    const workflowNames = new Map(workflowRows.map(row => [row.id, row.name || 'Workflow']))
    const executionStatuses = new Map(executionRows.map(row => [row.id, row.status]))

    const eventsByIncident = new Map<string, Array<Record<string, unknown>>>()
    if (ids.length) {
      const { data: events, error: eventsError } = await supabaseAdmin.from('execution_ai_incident_events')
        .select('id,incident_id,actor_id,event_type,metadata,created_at')
        .eq('org_id', ctx.orgId).in('incident_id', ids)
        .order('created_at', { ascending: true }).limit(500)
      if (eventsError) return serverError('Could not load incident audit history')
      for (const event of events || []) {
        const key = String(event.incident_id)
        const current = eventsByIncident.get(key) || []
        current.push({ id: event.id, actorId: event.actor_id, eventType: event.event_type, metadata: event.metadata, createdAt: event.created_at })
        eventsByIncident.set(key, current)
      }
    }

    return ok(incidents.map(row => ({
      id: String(row.id),
      executionId: String(row.execution_id),
      workflowId: String(row.workflow_id),
      workflowName: workflowNames.get(String(row.workflow_id)) || 'Workflow',
      executionStatus: executionStatuses.get(String(row.execution_id)) || 'unknown',
      status: String(row.status),
      baseWorkflowVersion: Number(row.base_workflow_version),
      proposalSha256: row.proposal_sha256 ? String(row.proposal_sha256) : null,
      proposalDiff: redactSensitive(row.proposal_diff),
      diagnosis: redactSensitive(row.diagnosis),
      reviewNote: row.review_note ? String(row.review_note) : null,
      selfApproved: row.self_approved === true,
      reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
      appliedBy: row.applied_by ? String(row.applied_by) : null,
      reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
      appliedVersion: typeof row.applied_version === 'number' ? row.applied_version : null,
      outcomeStatus: row.outcome_status ? String(row.outcome_status) : null,
      outcomeExecutionId: row.outcome_execution_id ? String(row.outcome_execution_id) : null,
      outcomeRecordedAt: row.outcome_recorded_at ? String(row.outcome_recorded_at) : null,
      createdAt: String(row.created_at),
      events: eventsByIncident.get(String(row.id)) || [],
    })))
  },
})