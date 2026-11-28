import { createHandlers, ok, badRequest, notFound, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

export const { PATCH } = createHandlers({
  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.id)) return notFound('Proposal not found')
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid proposal decision')
    const input = body as Record<string, unknown>
    if (input.status !== 'approved' && input.status !== 'rejected') return badRequest('status must be approved or rejected')
    if (typeof input.payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.payloadSha256)) return badRequest('A valid proposal payload hash is required')
    if (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 2000)) return badRequest('note must be at most 2000 characters')
    const { data, error } = await supabaseAdmin.rpc('resolve_agent_action_proposal', {
      p_proposal_id: params.id,
      p_org_id: ctx.orgId,
      p_reviewer_id: ctx.userId,
      p_status: input.status,
      p_expected_payload_sha256: input.payloadSha256,
      p_review_note: typeof input.note === 'string' ? input.note : null,
    })
    if (error) {
      logger.error({ error, proposalId: params.id, orgId: ctx.orgId }, 'Could not resolve agent action proposal')
      return serverError('Could not resolve agent action proposal')
    }
    if (!data || typeof data !== 'object') return serverError('Invalid proposal decision response')
    const result = data as Record<string, unknown>
    if (result.error === 'proposal_not_found') return notFound('Proposal not found')
    if (result.error === 'proposal_not_pending') return badRequest('Proposal is no longer pending')
    if (result.error === 'proposal_expired') return badRequest('Proposal expired and cannot be reviewed')
    if (result.error === 'different_reviewer_required') return forbidden('Your agent run proposed this action, so another owner or admin must approve it. You can still reject it.')
    if (result.error === 'payload_hash_mismatch') return badRequest('Proposal payload changed; refresh before reviewing')
    if (result.error) return badRequest('Proposal could not be reviewed')
    return ok({ ...result, executionStarted: false, message: 'Decision recorded. This proposal has not been executed.' })
  },
})
