import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, notFound, serverError, forbidden, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { validateInput, DecideMcpToolCallRequestSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { writeAuditLog } from '@/services/audit-log'
import { IdempotencyConflictError } from '@/services/execution-engine'
import { runApprovalDeps } from '@/services/mcp-run-approval'
import { decideReviewerRule, otherReviewerExists } from '@/services/mcp-reviewers'
import { hashRunRequest } from '@/services/mcp-run-requests'

const conflict = (message: string) => NextResponse.json({ success: false, error: message }, { status: 409 })

/**
 * Approve or reject one held run. Owner/admin session only; never reachable with API tokens.
 * Approval starts the run at most once: pending -> starting is one conditional UPDATE, and the
 * execution key ("mcp:<tokenId>:<key>") also makes the engine itself converge on one run. Before
 * the claim the token must still be active and the workflow still enabled for it.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(DecideMcpToolCallRequestSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { data: request, error: requestError } = await supabaseAdmin.from(TABLES.mcp_run_requests)
      .select('id,api_token_id,workflow_id,project_id,trigger_data,request_sha256,idempotency_key,status,expires_at,requested_by')
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (requestError) return serverError('Failed to load request')
    if (!request) return notFound('Request not found')
    if (request.status !== 'pending') return conflict(`This request is already ${request.status}`)

    const now = new Date()
    const reviewFields = { reviewed_by: ctx.userId, reviewed_at: now.toISOString(), review_note: parsed.data.note ?? null }

    if (parsed.data.decision === 'reject') {
      const { data: rejected, error } = await supabaseAdmin.from(TABLES.mcp_run_requests).update({ status: 'rejected', ...reviewFields })
        .eq('id', request.id).eq('org_id', ctx.orgId).eq('status', 'pending').select('id').maybeSingle()
      if (error) return serverError('Failed to reject request')
      if (!rejected) return conflict('This request was already decided')
      return ok({ id: request.id, status: 'rejected' })
    }

    // Approve. Everything that can refuse is checked BEFORE the one-time claim.
    let selfApproved = false
    {
      const requestedBy = (request.requested_by as string | null) ?? null
      let others = false
      if (requestedBy === ctx.userId) {
        try { others = await otherReviewerExists(ctx.orgId, ctx.userId) } catch { return serverError('Failed to check reviewers') }
      }
      const verdict = decideReviewerRule({ requestedBy, reviewerId: ctx.userId, otherReviewerExists: others })
      if (!verdict.allowed) return forbidden(verdict.message)
      selfApproved = verdict.selfApproved
    }
    if (new Date(String(request.expires_at)) <= now) return conflict('This request has expired')
    const triggerData = (request.trigger_data ?? {}) as Record<string, unknown>
    if (hashRunRequest(String(request.workflow_id), triggerData) !== request.request_sha256) {
      return serverError('Stored request failed its integrity check')
    }

    // The token may have been revoked or its workflow list changed since the request was queued.
    const { data: token, error: tokenError } = await supabaseAdmin.from(TABLES.api_tokens)
      .select('id,mcp_allowed_workflow_ids,revoked_at,expires_at').eq('id', request.api_token_id).eq('org_id', ctx.orgId).maybeSingle()
    if (tokenError) return serverError('Failed to check the token')
    const tokenExpired = token?.expires_at ? new Date(String(token.expires_at)) <= now : false
    const allowed = token && Array.isArray(token.mcp_allowed_workflow_ids) ? token.mcp_allowed_workflow_ids.map(String) : []
    if (!token || token.revoked_at || tokenExpired) return conflict('The token that asked for this run is no longer active. Reject the request.')
    if (!allowed.includes(String(request.workflow_id))) return conflict('This workflow is no longer enabled for that token. Reject the request.')

    const { data: claimed, error: claimError } = await supabaseAdmin.from(TABLES.mcp_run_requests)
      .update({ status: 'starting', ...reviewFields, self_approved: selfApproved })
      .eq('id', request.id).eq('org_id', ctx.orgId).eq('status', 'pending').gt('expires_at', now.toISOString()).select('id').maybeSingle()
    if (claimError?.message?.includes('mcp_reviewer_rule')) return forbidden('Another owner or admin must approve this request')
    if (claimError) return serverError('Failed to start the approved run')
    if (!claimed) return conflict('This request was already decided or has expired')

    const finish = (fields: Record<string, unknown>) => supabaseAdmin.from(TABLES.mcp_run_requests).update(fields)
      .eq('id', request.id).eq('org_id', ctx.orgId).eq('status', 'starting')
    try {
      const executionId = await runApprovalDeps.start({
        workflowId: String(request.workflow_id), projectId: String(request.project_id),
        userId: (request.requested_by as string | null) ?? undefined, triggeredBy: 'api', triggerData,
        requireActive: true, triggerIdempotencyKey: `mcp:${request.api_token_id}:${request.idempotency_key}`,
      })
      await finish({ status: 'started', execution_id: executionId })
      try {
        await writeAuditLog({
          orgId: ctx.orgId, userId: ctx.userId, action: 'mcp.workflow_run_approved', resourceType: 'workflow', resourceId: String(request.workflow_id),
          metadata: { apiTokenId: request.api_token_id, executionId, requestId: request.id, selfApproved },
        })
      } catch (err) { logger.error({ err, executionId }, 'Failed to write MCP run approval audit log') }
      return ok({ id: request.id, status: 'started', executionId })
    } catch (error) {
      const message = error instanceof IdempotencyConflictError ? error.message
        : error instanceof Error && /not active|inactive|invalid|not valid|Invalid trigger data/i.test(error.message) ? error.message.slice(0, 300)
        : 'Could not start the workflow'
      if (!(error instanceof Error) || message === 'Could not start the workflow') logger.error({ err: error, requestId: request.id }, 'Approved MCP run could not start')
      await finish({ status: 'failed', error: message.slice(0, 500) })
      return ok({ id: request.id, status: 'failed', error: message })
    }
  },
})
