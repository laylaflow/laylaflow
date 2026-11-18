import { createHandlers, ok, badRequest, forbidden, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'

export const { GET } = createHandlers({
  async GET(req, ctx) {
    const executionId = new URL(req.url).searchParams.get('executionId')?.trim() || ''
    if (!executionId || executionId.length > 200) return badRequest('executionId is required')
    const execution = await verifyOrgAccess(TABLES.executions, executionId, ctx.orgId)
    if (!execution) return forbidden('Execution not found in your organization')

    const { data: rows, error } = await supabaseAdmin.from('execution_ai_incidents')
      .select('id,org_id,project_id,workflow_id,execution_id,requested_by,evidence_sha256,diagnosis,proposal_diff,proposal_sha256,base_workflow_version,status,reviewed_by,self_approved,review_note,reviewed_at,applied_by,applied_version,applied_at,expires_at,created_at,updated_at')
      .eq('org_id', ctx.orgId).eq('execution_id', executionId)
      .order('created_at', { ascending: false }).limit(20)
    if (error) return serverError('Could not load execution incident history')

    const incidents = rows || []
    const ids = incidents.map(row => String(row.id))
    let eventsByIncident = new Map<string, Array<Record<string, unknown>>>()
    if (ids.length) {
      const { data: events, error: eventsError } = await supabaseAdmin.from('execution_ai_incident_events')
        .select('id,incident_id,actor_id,event_type,metadata,created_at')
        .eq('org_id', ctx.orgId).in('incident_id', ids)
        .order('created_at', { ascending: true }).limit(200)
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
      status: String(row.status),
      proposalSha256: row.proposal_sha256 ? String(row.proposal_sha256) : null,
      proposalDiff: redactSensitive(row.proposal_diff),
      diagnosis: redactSensitive(row.diagnosis),
      reviewNote: row.review_note ? String(row.review_note) : null,
      reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
      appliedVersion: typeof row.applied_version === 'number' ? row.applied_version : null,
      createdAt: String(row.created_at),
      events: eventsByIncident.get(String(row.id)) || [],
    })))
  },
})
