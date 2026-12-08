import { createHandlers, ok, badRequest, notFound, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { redactSecrets } from '@/lib/redaction'
import { readBoundedRequestJson } from '@/services/http-utils'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (!UUID.test(params.id)) return notFound('Execution incident not found')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 8 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    if (body.status !== 'approved' && body.status !== 'rejected') return badRequest('status must be approved or rejected')
    if (typeof body.proposalSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.proposalSha256)) {
      return badRequest('A valid proposal hash is required')
    }
    if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 2000)) {
      return badRequest('note must be at most 2000 characters')
    }

    const { data, error } = await supabaseAdmin.rpc('resolve_execution_ai_incident', {
      p_incident_id: params.id,
      p_org_id: ctx.orgId,
      p_reviewer_id: ctx.userId,
      p_status: body.status,
      p_expected_proposal_sha256: body.proposalSha256,
      p_review_note: typeof body.note === 'string' ? redactSecrets(body.note.trim()).slice(0, 2000) : null,
    })
    if (error) {
      logger.error({ error, incidentId: params.id, orgId: ctx.orgId }, 'Could not resolve execution AI incident')
      return serverError('Could not record the repair proposal decision')
    }
    if (!data || typeof data !== 'object') return serverError('Invalid incident decision response')
    const result = data as Record<string, unknown>
    if (result.error === 'incident_not_found') return notFound('Execution incident not found')
    if (result.error === 'reviewer_forbidden') return forbidden('Only organization owners and admins can review repair proposals')
    if (result.error === 'different_reviewer_required') return forbidden('Another owner or admin must approve a proposal you created. You can still reject it.')
    if (result.error === 'incident_not_pending') return badRequest('This repair proposal is no longer awaiting review')
    if (result.error === 'incident_expired') return badRequest('This repair proposal has expired')
    if (result.error === 'proposal_hash_mismatch') return badRequest('Proposal integrity check failed; refresh the incident before reviewing')
    if (result.error) return badRequest('The repair proposal could not be reviewed')
    return ok({ ...result, workflowChanged: false })
  },
})
