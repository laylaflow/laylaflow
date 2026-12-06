import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { assertAgentToolArguments, SAFE_AGENT_PROPOSAL_OPERATIONS } from '@/services/agent-tool-broker'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { executeIntegrationOperation } from '@/services/integration-manager'
import { AgentResourceDeniedError, assertResourceAllowed } from '@/services/agent-resource-scope'
import { loadAgentToolPolicy } from '@/services/agent-tool-policy'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    if (!UUID.test(params.id)) return notFound('Proposal not found')
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('A payload hash is required')
    const payloadSha256 = (body as Record<string, unknown>).payloadSha256
    if (typeof payloadSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(payloadSha256)) return badRequest('A valid proposal payload hash is required')

    // Organization resource limits, checked with the CURRENT policy before anything is claimed, so a limit set
    // after approval still applies and a refusal leaves the proposal untouched (it can run if the limit is lifted).
    {
      let policy
      try { policy = await loadAgentToolPolicy(ctx.orgId) }
      catch { return serviceUnavailable('Action execution is temporarily unavailable') }
      const { data: stored, error: storedError } = await supabaseAdmin.from('agent_action_proposals')
        .select('integration_id,operation,action_payload').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
      if (storedError) return serviceUnavailable('Action execution is temporarily unavailable')
      if (!stored) return notFound('Proposal not found')
      const storedArgs = (stored.action_payload as { arguments?: unknown } | null)?.arguments
      try {
        assertResourceAllowed(policy.allowedResources, String(stored.integration_id || ''), String(stored.operation || ''),
          storedArgs && typeof storedArgs === 'object' && !Array.isArray(storedArgs) ? storedArgs as Record<string, unknown> : {})
      } catch (error) {
        if (error instanceof AgentResourceDeniedError) return forbidden(`${error.message} The action was not executed.`)
        throw error
      }
    }

    // Claim and verify the exact immutable proposal atomically. A second request
    // can never invoke the provider after the first request has claimed it.
    const { data, error } = await supabaseAdmin.rpc('claim_agent_action_proposal_execution', {
      p_proposal_id: params.id, p_org_id: ctx.orgId, p_executor_id: ctx.userId,
      p_expected_payload_sha256: payloadSha256,
    })
    if (error) {
      logger.error({ error, proposalId: params.id, orgId: ctx.orgId }, 'Could not claim agent action proposal execution')
      return serviceUnavailable('Action execution is temporarily unavailable')
    }
    if (!data || typeof data !== 'object') return serverError('Invalid execution claim response')
    const claim = data as Record<string, unknown>
    if (claim.error === 'proposal_not_found') return notFound('Proposal not found')
    if (claim.error === 'different_executor_required') return forbidden('Your agent run proposed this action, so another owner or admin must execute it.')
    if (claim.error === 'approver_not_authorized') return forbidden('The person who approved this action is no longer an owner or admin, so the approval no longer counts. Revoke it and approve the action again.')
    if (claim.error === 'proposal_not_approved') return badRequest('Approve the proposal before execution')
    if (claim.error === 'proposal_expired') return badRequest('Proposal expired and cannot be executed')
    if (claim.error === 'payload_hash_mismatch' || claim.error === 'payload_integrity_failure') return badRequest('Proposal payload integrity check failed')
    if (claim.error === 'execution_already_claimed') return badRequest(`Execution cannot be retried (status: ${String(claim.execution_status || 'unknown')})`)
    if (claim.error === 'project_scope_mismatch' || claim.error === 'credential_scope_mismatch') return forbidden('Project or credential scope changed; action was not executed')
    if (claim.error) return badRequest('Proposal could not be claimed for execution')

    const integrationId = String(claim.integration_id || '')
    const operation = String(claim.operation || '')
    const allowed = SAFE_AGENT_PROPOSAL_OPERATIONS[integrationId] || []
    if (!allowed.includes(operation)) {
      await finish(claim, ctx.orgId, ctx.userId, 'failed', 'OPERATION_NOT_ALLOWED', 0)
      return forbidden('This operation is not enabled for agent execution')
    }
    const manifest = loadIntegrationManifest(integrationId)
    const operationDefinition = manifest?.operations.find((candidate) => candidate.key === operation)
    if (!operationDefinition) {
      await finish(claim, ctx.orgId, ctx.userId, 'failed', 'OPERATION_NOT_FOUND', 0)
      return forbidden('The approved operation is no longer registered')
    }
    const payload = claim.action_payload
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      await finish(claim, ctx.orgId, ctx.userId, 'failed', 'INVALID_ACTION_PAYLOAD', 0)
      return badRequest('Proposal payload is invalid')
    }
    const args = (payload as Record<string, unknown>).arguments
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      await finish(claim, ctx.orgId, ctx.userId, 'failed', 'INVALID_ACTION_ARGUMENTS', 0)
      return badRequest('Proposal arguments are invalid')
    }

    try { assertAgentToolArguments(operationDefinition, args as Record<string, unknown>) }
    catch {
      await finish(claim, ctx.orgId, ctx.userId, 'failed', 'INVALID_ACTION_ARGUMENTS', 0)
      return badRequest('Approved arguments no longer match the operation schema')
    }

    const startedAt = Date.now()
    try {
      // No automatic retries. Any thrown transport/provider error is treated as
      // unknown because the remote side effect may have happened before timeout.
      const result = await executeIntegrationOperation(
        String(claim.credential_id), operation, args as Record<string, unknown>, AbortSignal.timeout(30_000),
        { projectId: String(claim.project_id), integrationId, requireValid: true, orgId: ctx.orgId },
      )
      if (result.error) {
        // The connector's generic error contract cannot prove that a remote
        // side effect did not occur. Conservatively persist an ambiguous result.
        await finish(claim, ctx.orgId, ctx.userId, 'unknown', 'PROVIDER_OUTCOME_UNKNOWN', Date.now() - startedAt)
        logger.warn({ proposalId: params.id, orgId: ctx.orgId, integrationId, operation, executionStatus: 'unknown' }, 'Approved agent action outcome is ambiguous')
        return ok({ proposalId: params.id, executionStatus: 'unknown', result: null, message: 'Provider outcome is ambiguous. Do not retry; reconcile with the provider.' })
      }
      const { data: finished, error: finishError } = await supabaseAdmin.rpc('finish_agent_action_proposal_execution', {
        p_proposal_id: params.id, p_org_id: ctx.orgId, p_executor_id: ctx.userId,
        p_status: 'succeeded', p_result_code: 'SUCCEEDED', p_duration_ms: Date.now() - startedAt,
      })
      if (finishError || !finished || typeof finished !== 'object' || (finished as Record<string, unknown>).error) {
        logger.error({ proposalId: params.id, orgId: ctx.orgId }, 'Provider action succeeded but durable result finalization failed')
        return serverError('Action may have succeeded, but its final status could not be saved. Do not retry; reconcile with the provider.')
      }
      return ok({ proposalId: params.id, executionStatus: 'succeeded', result: null, message: 'Approved action executed once. Provider response details are not returned.' })
    } catch (error) {
      try { await finish(claim, ctx.orgId, ctx.userId, 'unknown', 'PROVIDER_OUTCOME_UNKNOWN', Date.now() - startedAt) }
      catch (finishError) { logger.error({ proposalId: params.id, finishError }, 'Could not persist ambiguous agent action outcome') }
      logger.warn({ proposalId: params.id, orgId: ctx.orgId, integrationId, operation, error: sanitizeErrorMessage(error instanceof Error ? error.message : 'Execution failed') }, 'Approved agent action outcome is unknown')
      return ok({ proposalId: params.id, executionStatus: 'unknown', result: null, message: 'The provider outcome is ambiguous. Do not retry; reconcile with the provider before taking further action.' })
    }
  },
})

async function finish(claim: Record<string, unknown>, orgId: string, userId: string, status: 'succeeded' | 'failed' | 'unknown', code: string, durationMs: number) {
  const { data, error } = await supabaseAdmin.rpc('finish_agent_action_proposal_execution', {
    p_proposal_id: String(claim.id), p_org_id: orgId, p_executor_id: userId,
    p_status: status, p_result_code: code, p_duration_ms: durationMs,
  })
  if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).error) throw new Error('Could not persist agent action execution status')
}
