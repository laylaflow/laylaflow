import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { assertAgentToolArguments, SAFE_AGENT_PROPOSAL_OPERATIONS } from '@/services/agent-tool-broker'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { AgentResourceDeniedError, assertResourceAllowed } from '@/services/agent-resource-scope'
import { loadAgentToolPolicy } from '@/services/agent-tool-policy'
import { restoreRedactedPlaceholders, UnrestorableRedactionError } from '@/services/agent-proposal-edit'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Correct a pending agent action before it is approved. The edit replaces the
 * arguments, moves the proposal to a new payload hash, and keeps it pending, so
 * the reviewer must approve the edited version. Nothing runs here.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (!UUID.test(params.id)) return notFound('Proposal not found')
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('A payload hash and arguments are required')
    const input = body as Record<string, unknown>
    if (typeof input.payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.payloadSha256)) return badRequest('A valid proposal payload hash is required')
    const args = input.arguments
    if (!args || typeof args !== 'object' || Array.isArray(args)) return badRequest('Edited arguments must be an object')
    const newArgs = args as Record<string, unknown>

    const { data: stored, error: storedError } = await supabaseAdmin.from('agent_action_proposals')
      .select('integration_id,operation,action_payload,status')
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (storedError) return serviceUnavailable('Proposal editing is temporarily unavailable')
    if (!stored) return notFound('Proposal not found')
    if (stored.status !== 'pending') return badRequest('Only a pending proposal can be edited')

    // Put back any sensitive value the reviewer saw only as a placeholder, so it is never overwritten.
    const storedArgs = (stored.action_payload as { arguments?: unknown } | null)?.arguments
    let restoredArgs: Record<string, unknown>
    try { restoredArgs = restoreRedactedPlaceholders(newArgs, storedArgs) as Record<string, unknown> }
    catch (error) {
      if (error instanceof UnrestorableRedactionError) return badRequest(`${error.message}. Re-enter the value.`)
      throw error
    }

    const integrationId = String(stored.integration_id || '')
    const operation = String(stored.operation || '')
    if (!(SAFE_AGENT_PROPOSAL_OPERATIONS[integrationId] || []).includes(operation)) {
      return forbidden('This operation is not enabled for agent execution')
    }
    const manifest = loadIntegrationManifest(integrationId)
    const operationDefinition = manifest?.operations.find(candidate => candidate.key === operation)
    if (!operationDefinition) return forbidden('The operation is no longer registered')

    try { assertAgentToolArguments(operationDefinition, restoredArgs) }
    catch { return badRequest('Edited arguments do not match the operation schema') }

    // The organization's resource limits apply to the edited arguments, not the original ones.
    {
      let policy
      try { policy = await loadAgentToolPolicy(ctx.orgId) }
      catch { return serviceUnavailable('Proposal editing is temporarily unavailable') }
      try { assertResourceAllowed(policy.allowedResources, integrationId, operation, restoredArgs) }
      catch (error) {
        if (error instanceof AgentResourceDeniedError) return forbidden(`${error.message} The edit was not saved.`)
        throw error
      }
    }

    const currentPayload = stored.action_payload && typeof stored.action_payload === 'object' && !Array.isArray(stored.action_payload)
      ? stored.action_payload as Record<string, unknown>
      : {}
    const newPayload = { ...currentPayload, arguments: restoredArgs }

    const { data, error } = await supabaseAdmin.rpc('edit_agent_action_proposal', {
      p_proposal_id: params.id,
      p_org_id: ctx.orgId,
      p_editor_id: ctx.userId,
      p_expected_payload_sha256: input.payloadSha256,
      p_new_action_payload: newPayload,
    })
    if (error) {
      logger.error({ error, proposalId: params.id, orgId: ctx.orgId }, 'Could not edit agent action proposal')
      return serverError('Could not edit agent action proposal')
    }
    if (!data || typeof data !== 'object') return serverError('Invalid proposal edit response')
    const result = data as Record<string, unknown>
    if (result.error === 'proposal_not_found') return notFound('Proposal not found')
    if (result.error === 'proposal_not_pending') return badRequest('Only a pending proposal can be edited')
    if (result.error === 'proposal_expired') return badRequest('Proposal expired and cannot be edited')
    if (result.error === 'payload_hash_mismatch') return badRequest('Proposal changed; refresh before editing')
    if (result.error === 'payload_unchanged') return badRequest('The edit does not change the proposal')
    if (result.error === 'payload_duplicate') return badRequest('An identical proposal already exists')
    if (result.error) return badRequest('Proposal could not be edited')
    return ok({ ...result, executionStarted: false, message: 'Edited. The edited version must be approved before it can run.' })
  },
})
