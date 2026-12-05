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
      .select('id,org_id,project_id,workflow_id,status,proposal_sha256,proposal_diff,base_workflow_version,applied_version')
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (incidentError) return serverError('Could not load the approved repair proposal')
    if (!incident) return notFound('Execution incident not found')
    if (incident.proposal_sha256 !== body.proposalSha256) return badRequest('Proposal integrity check failed; refresh the incident')
    if (incident.status === 'applied') return ok({ incidentId: incident.id, status: 'applied', version: typeof incident.applied_version === 'number' ? incident.applied_version : null, alreadyApplied: true })
    if (incident.status !== 'approved') return badRequest('The repair proposal must be approved before it can be applied')
    if (!Array.isArray(incident.proposal_diff) || incident.proposal_diff.length < 1 || incident.proposal_diff.length > 5) {
      return badRequest('This incident has no valid executable repair proposal')
    }

    const workflow = await verifyOrgAccess(TABLES.workflows, String(incident.workflow_id), ctx.orgId)
    if (!workflow || String(workflow.project_id) !== String(incident.project_id)) return notFound('Workflow not found')

    // Build a candidate only for validation. The database applies the immutable
    // diff itself under a row lock; no full workflow copy is persisted in incident storage.
    let validationErrors: unknown[] = []
    if (Number(workflow.version) === Number(incident.base_workflow_version)) {
      try {
        const candidate = structuredClone(workflow.definition as import('@/lib/types').WorkflowDefinition)
        let patchShapeValid = Array.isArray(candidate.nodes)
        for (const rawChange of incident.proposal_diff) {
          if (!rawChange || typeof rawChange !== 'object') { patchShapeValid = false; break }
          const change = rawChange as Record<string, unknown>
          if (typeof change.nodeId !== 'string') { patchShapeValid = false; break }
          const node = candidate.nodes.find(item => item.id === change.nodeId)
          if (!node) { patchShapeValid = false; break }
          if (change.path === 'data.maxRetries') {
            const method = String(node.data.method ?? 'GET').toUpperCase()
            if (node.type !== 'http_request' || !['GET', 'HEAD', 'OPTIONS'].includes(method)
              || !Number.isInteger(change.after) || Number(change.after) < 0 || Number(change.after) > 3) {
              patchShapeValid = false
              break
            }
            const current = node.data.maxRetries ?? node.data.max_retries ?? 3
            if (current !== change.before || !Number.isInteger(Number(current)) || Number(change.after) >= Number(current)) {
              patchShapeValid = false
              break
            }
            node.data.maxRetries = Number(change.after)
          } else if (change.path === 'data.timeout') {
            const method = String(node.data.method ?? 'GET').toUpperCase()
            if (node.type !== 'http_request' || !['GET', 'HEAD', 'OPTIONS'].includes(method)
              || !Number.isInteger(change.after) || Number(change.after) < 1000 || Number(change.after) > 300000) {
              patchShapeValid = false
              break
            }
            const requestedTimeout = Number(node.data.timeout)
            const current = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.min(requestedTimeout, 300000) : 300000
            if (!Number.isInteger(current) || current !== change.before || Number(change.after) <= current) {
              patchShapeValid = false
              break
            }
            node.data.timeout = Number(change.after)
          } else {
            patchShapeValid = false
            break
          }
        }
        if (!patchShapeValid) {
          validationErrors = [{ code: 'REPAIR_DIFF_MISMATCH' }]
        } else {
          const parsed = WorkflowDefinitionSchema.safeParse(candidate)
          if (!parsed.success) {
            validationErrors = parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
          } else {
            const validation = validateWorkflowDAG(parsed.data as import('@/lib/types').WorkflowDefinition)
            if (!validation.isValid) validationErrors = validation.errors
          }
        }
      } catch {
        validationErrors = [{ code: 'REPAIR_DEFINITION_INVALID' }]
      }
    }

    const { data, error } = await supabaseAdmin.rpc('apply_execution_ai_incident_repair', {
      p_incident_id: params.id,
      p_org_id: ctx.orgId,
      p_actor_id: ctx.userId,
      p_expected_proposal_sha256: body.proposalSha256,
      p_validation_errors: validationErrors,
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
    if (result.error === 'workflow_changed' || result.error === 'repair_node_missing') return NextResponse.json({ success: false, error: 'The workflow changed after this proposal was created. Diagnose the latest execution and create a fresh proposal.', code: 'REPAIR_PROPOSAL_STALE' }, { status: 409 })
    if (result.error === 'invalid_proposal_change' || result.error === 'invalid_retry_value' || result.error === 'unsafe_retry_change' || result.error === 'unsafe_timeout_change') return NextResponse.json({ success: false, error: 'The stored repair diff failed its safety checks and was not applied.', code: 'REPAIR_DIFF_INVALID' }, { status: 409 })
    if (result.error === 'proposed_workflow_invalid') return NextResponse.json({ success: false, error: 'The proposed workflow failed validation and was not applied.', code: 'REPAIR_DEFINITION_INVALID' }, { status: 409 })
    if (result.error) return badRequest('The approved repair proposal could not be applied')

    // Draft / publish model (migration 0226): the repair RPC lands the fix
    // as a draft revision. A live workflow must keep serving the repair, so
    // promote it immediately. The diff only tunes http_request retry/timeout
    // values — it adds no external writes — and the apply was already
    // owner/admin-gated with an integrity-checked proposal, so the promotion
    // reuses that proof instead of re-running the publish review.
    let publishedVersion: number | null = null
    if (result.already_applied !== true && typeof result.version === 'number') {
      const { data: wfRow, error: wfRowError } = await supabaseAdmin
        .from(TABLES.workflows)
        .select('is_active')
        .eq('id', String(incident.workflow_id))
        .maybeSingle()
      if (!wfRowError && wfRow?.is_active === true) {
        const { data: promoted, error: promoteError } = await supabaseAdmin.rpc('publish_workflow', {
          p_workflow_id: String(incident.workflow_id),
          p_actor_user_id: ctx.userId,
          p_is_valid: true,
          p_validation_errors: [],
        })
        if (promoteError) {
          logger.error({ promoteError, incidentId: params.id, workflowId: incident.workflow_id }, 'Repair applied to the draft but publishing failed')
        } else if (promoted && typeof (promoted as Record<string, unknown>).published_version === 'number') {
          publishedVersion = (promoted as Record<string, unknown>).published_version as number
        }
      }
    }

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
    return ok({ incidentId: result.id, status: result.status, version: result.version, publishedVersion, alreadyApplied: result.already_applied === true })
  },
})
