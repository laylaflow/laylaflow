import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { readBoundedRequestJson } from '@/services/http-utils'
import { writeAuditLog } from '@/services/audit-log'
import logger from '@/lib/logger'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (!UUID.test(params.id)) return notFound('Execution incident not found')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 4096) }
    catch { return badRequest('Invalid or oversized JSON body') }
    if (typeof body.proposalSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.proposalSha256)) {
      return badRequest('A valid proposal hash is required')
    }

    const { data: incident, error: incidentError } = await supabaseAdmin.from('execution_ai_incidents')
      .select('id,org_id,project_id,workflow_id,status,proposal_sha256,proposed_definition')
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (incidentError) return serverError('Could not load the approved repair proposal')
    if (!incident) return notFound('Execution incident not found')
    if (incident.status === 'applied') return ok({ incidentId: incident.id, status: 'applied', version: null, alreadyApplied: true })
    if (incident.status !== 'approved') return badRequest('The repair proposal must be approved before it can be applied')
    if (incident.proposal_sha256 !== body.proposalSha256) return badRequest('Proposal integrity check failed; refresh the incident')
    if (!incident.proposed_definition || typeof incident.proposed_definition !== 'object') {
      return badRequest('This incident has no executable repair proposal')
    }

    const workflow = await verifyOrgAccess(TABLES.workflows, String(incident.workflow_id), ctx.orgId)
    if (!workflow || String(workflow.project_id) !== String(incident.project_id)) return notFound('Workflow not found')
    const parsed = WorkflowDefinitionSchema.safeParse(incident.proposed_definition)
    if (!parsed.success) return NextResponse.json({ success: false, error: 'The proposed workflow definition is invalid', code: 'REPAIR_DEFINITION_INVALID' }, { status: 409 })
    const validation = validateWorkflowDAG(parsed.data as import('@/lib/types').WorkflowDefinition)
    if (!validation.isValid) {
      return NextResponse.json({ success: false, error: 'The proposed workflow no longer passes DAG validation', code: 'REPAIR_DAG_INVALID' }, { status: 409 })
    }

    const { data, error } = await supabaseAdmin.rpc('apply_execution_ai_incident_repair', {
      p_incident_id: params.id,
      p_org_id: ctx.orgId,
      p_actor_id: ctx.userId,
      p_expected_proposal_sha256: body.proposalSha256,
      p_validation_errors: validation.errors,
    })
    if (error) {
      logger.error({ error, incidentId: params.id, workflowId: incident.workflow_id, orgId: ctx.orgId }, 'Could not apply execution repair proposal')
      return serverError('Could not apply the approved repair proposal')
    }
    if (!data || typeof data !== 'object') return serverError('Invalid repair application response')
    const result = data as Record<string, unknown>
    if (result.error === 'incident_not_found') return notFound('Execution incident not found')
    if (result.error === 'actor_forbidden') return forbidden('Only organization owners and admins can apply workflow repairs')
    if (result.error === 'incident_not_approved') return badRequest('The repair proposal is not approved')
    if (result.error === 'incident_expired') return badRequest('The approved repair proposal has expired')
    if (result.error === 'proposal_hash_mismatch') return badRequest('Proposal integrity check failed')
    if (result.error === 'workflow_changed') return NextResponse.json({ success: false, error: 'The workflow changed after this proposal was created. Diagnose the latest execution and create a fresh proposal.', code: 'REPAIR_PROPOSAL_STALE' }, { status: 409 })
    if (result.error === 'proposed_workflow_invalid') return NextResponse.json({ success: false, error: 'The proposed workflow failed validation and was not applied.', code: 'REPAIR_DEFINITION_INVALID' }, { status: 409 })
    if (result.error) return badRequest('The approved repair proposal could not be applied')

    if (result.already_applied !== true) {
      try {
        await writeAuditLog({
          orgId: ctx.orgId,
          userId: ctx.userId,
          action: 'execution_ai_repair_applied',
          resourceType: 'workflow',
          resourceId: String(incident.workflow_id),
          metadata: { incidentId: params.id, workflowVersion: result.version },
        })
      } catch (auditError) {
        // The transactional incident event is authoritative; this secondary
        // chained audit writer must not misreport a committed workflow update.
        logger.error({ err: auditError, incidentId: params.id }, 'Repair applied but secondary audit log write failed')
      }
    }
    return ok({ incidentId: result.id, status: result.status, version: result.version, alreadyApplied: result.already_applied === true })
  },
})
