import { createHandlers, ok, badRequest, notFound, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.id)) return notFound('Proposal not found')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid proposal revocation')
    const input = body as Record<string, unknown>
    if (typeof input.payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.payloadSha256)) {
      return badRequest('A valid proposal payload hash is required')
    }

    const { data, error } = await supabaseAdmin.rpc('revoke_agent_action_proposal', {
      p_proposal_id: params.id,
      p_org_id: ctx.orgId,
      p_actor_id: ctx.userId,
      p_expected_payload_sha256: input.payloadSha256,
    })
    if (error) {
      logger.error({ error, proposalId: params.id, orgId: ctx.orgId }, 'Could not revoke approved agent action proposal')
      return serverError('Could not revoke approved agent action proposal')
    }
    if (!data || typeof data !== 'object') return serverError('Invalid proposal revocation response')
    const result = data as Record<string, unknown>
    if (result.error === 'proposal_not_found') return notFound('Proposal not found')
    if (result.error === 'proposal_not_approved') return badRequest('Only an approved proposal can be revoked')
    if (result.error === 'execution_already_claimed') return badRequest('Execution has already been claimed; revocation is no longer safe')
    if (result.error === 'proposal_expired') return badRequest('The proposal expired and can no longer be revoked')
    if (result.error === 'payload_hash_mismatch') return badRequest('Proposal payload changed; refresh before revoking')
    if (result.error === 'invalid_actor') return forbidden('A valid reviewer identity is required')
    if (result.error) return badRequest('Proposal could not be revoked')
    return ok({ ...result, executionStarted: false, message: 'Approved proposal revoked. It can no longer be executed.' })
  },
})
