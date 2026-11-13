import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, notFound, serverError, forbidden, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, DecideMcpToolCallRequestSchema } from '@/lib/validations'
import { UnsafeUrlError } from '@/lib/url-safety'
import { resolveMcpTarget, isMcpCredentialFailure, type McpServerAuthRow } from '@/services/mcp-target'
import { readBoundedRequestJson } from '@/services/http-utils'
import { callRemoteTool, McpClientError, type McpServerTarget } from '@/services/mcp-client'
import { canRunApprovedRequest, hashMcpArguments, type McpToolGrantRow } from '@/services/mcp-server-registry'
import { decideReviewerRule, otherReviewerExists } from '@/services/mcp-reviewers'
import { AgentToolPolicyUnavailableError, loadAgentToolPolicy } from '@/services/agent-tool-policy'
import { AgentResourceDeniedError, assertResourceAllowed } from '@/services/agent-resource-scope'

const conflict = (message: string) => NextResponse.json({ success: false, error: message }, { status: 409 })

/**
 * Approve or reject one queued call. Owner/admin session only; never reachable with API tokens.
 * Approval runs the call exactly once: pending -> running is a single conditional UPDATE, so a
 * double click or a retry gets a conflict instead of a second run. The stored arguments are
 * what is sent, after their hash is re-checked. Results are returned once and not stored.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(DecideMcpToolCallRequestSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { data: request, error: requestError } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests)
      .select('id,server_id,tool_name,arguments,arguments_sha256,server_url,status,expires_at,requested_by,proposed_by_agent_run_id')
      .eq('id', params.requestId).eq('server_id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (requestError) return serverError('Failed to load request')
    if (!request) return notFound('Request not found')
    if (request.status !== 'pending') return conflict(`This request is already ${request.status}`)

    const now = new Date()
    const reviewFields = { reviewed_by: ctx.userId, reviewed_at: now.toISOString(), review_note: parsed.data.note ?? null }

    if (parsed.data.decision === 'reject') {
      const { data: rejected, error } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests).update({ status: 'rejected', ...reviewFields })
        .eq('id', request.id).eq('org_id', ctx.orgId).eq('status', 'pending').select('id').maybeSingle()
      if (error) return serverError('Failed to reject request')
      if (!rejected) return conflict('This request was already decided')
      return ok({ id: request.id, status: 'rejected' })
    }

    // Approve. Everything that can refuse is checked BEFORE the one-time claim.
    // Reviewer rule: you cannot approve what you queued while another owner/admin exists.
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
    // A call an agent proposed is held to the organization's CURRENT agent resource limits, even if the limits
    // changed after the agent queued it. People's own requests (workflows, the test console) are not agent calls.
    if (request.proposed_by_agent_run_id != null) {
      try { assertResourceAllowed((await loadAgentToolPolicy(ctx.orgId)).allowedResources, 'mcp', 'call', { server_id: String(request.server_id) }) }
      catch (error) {
        if (error instanceof AgentResourceDeniedError) return forbidden(`${error.message} The call was not made.`)
        if (error instanceof AgentToolPolicyUnavailableError) return NextResponse.json({ success: false, error: 'Approval is temporarily unavailable' }, { status: 503 })
        return serverError('Failed to check agent limits')
      }
    }
    if (hashMcpArguments(request.arguments as Record<string, unknown>) !== request.arguments_sha256) {
      return serverError('Stored request failed its integrity check')
    }
    const { data: server, error: serverErr } = await supabaseAdmin.from(TABLES.mcp_servers)
      .select('id,server_url,auth_type,auth_header_name,encrypted_auth,status').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (serverErr) return serverError('Failed to load MCP server')
    if (!server) return notFound('MCP server not found')
    const { data: grant, error: grantErr } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants).select('enabled,read_only,server_url')
      .eq('server_id', params.id).eq('org_id', ctx.orgId).eq('tool_name', String(request.tool_name)).maybeSingle()
    if (grantErr) return serverError('Failed to check tool grant')
    const refusal = canRunApprovedRequest(String(server.status), String(server.server_url), String(request.server_url), (grant as McpToolGrantRow | null) ?? null)
    if (refusal) return conflict(refusal)

    let target: McpServerTarget
    try { target = await resolveMcpTarget(ctx.orgId, server as unknown as McpServerAuthRow) }
    catch (error) {
      // Nothing was claimed yet, so the request stays pending and can be approved after reconnecting.
      if (isMcpCredentialFailure(error)) return conflict(error.message)
      return serverError('Stored credential could not be read. Re-enter it and try again.')
    }

    const { data: claimed, error: claimError } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests)
      .update({ status: 'running', ...reviewFields, self_approved: selfApproved })
      .eq('id', request.id).eq('org_id', ctx.orgId).eq('status', 'pending').gt('expires_at', now.toISOString()).select('id').maybeSingle()
    // The database enforces the same rule: another admin may have joined since the check above.
    if (claimError?.message?.includes('mcp_reviewer_rule')) return forbidden('Another owner or admin must approve this request')
    if (claimError) return serverError('Failed to start the approved call')
    if (!claimed) return conflict('This request was already decided or has expired')

    let outcome: { status: 'succeeded' | 'failed'; summary: string; result: Record<string, unknown> }
    try {
      const result = await callRemoteTool(target, String(request.tool_name), request.arguments as Record<string, unknown>)
      outcome = result.isError
        ? { status: 'failed', summary: 'The server reported a tool error', result: { toolName: request.tool_name, ...result } }
        : { status: 'succeeded', summary: 'Completed', result: { toolName: request.tool_name, ...result } }
    } catch (e) {
      const message = e instanceof McpClientError || e instanceof UnsafeUrlError ? e.message : 'Could not call the MCP server'
      outcome = { status: 'failed', summary: message.slice(0, 500), result: { toolName: request.tool_name, isError: true, text: message, truncated: false } }
    }

    await supabaseAdmin.from(TABLES.mcp_tool_call_requests)
      .update({ status: outcome.status, finished_at: new Date().toISOString(), outcome_summary: outcome.summary })
      .eq('id', request.id).eq('org_id', ctx.orgId).eq('status', 'running')
    return ok({ id: request.id, status: outcome.status, ...outcome.result })
  },
})
