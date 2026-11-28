import { createHandlers, ok, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { otherReviewerExists } from '@/services/mcp-reviewers'

const COLUMNS = 'id,server_id,tool_name,arguments,arguments_sha256,requested_by,status,reviewed_by,self_approved,review_note,reviewed_at,finished_at,outcome_summary,expires_at,created_at,proposed_by_agent_run_id'

/** Owner/admin only: reviewers need the exact arguments, which may contain private data. */
export const { GET } = createHandlers({
  async GET(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data: server, error: serverErr } = await supabaseAdmin.from(TABLES.mcp_servers).select('id').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (serverErr) return serverError('Failed to load MCP server')
    if (!server) return notFound('MCP server not found')

    // Lazy expiry: waiting requests past their deadline can no longer be approved.
    await supabaseAdmin.from(TABLES.mcp_tool_call_requests).update({ status: 'expired' })
      .eq('server_id', params.id).eq('org_id', ctx.orgId).eq('status', 'pending').lt('expires_at', new Date().toISOString())

    const { data, error } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests).select(COLUMNS)
      .eq('server_id', params.id).eq('org_id', ctx.orgId).order('created_at', { ascending: false }).limit(50)
    if (error) return serverError('Failed to list requests')
    const rows = (data ?? []) as Array<Record<string, unknown>>
    // Only worth a lookup when the viewer queued something that is still waiting.
    const mineWaiting = rows.some((row) => row.status === 'pending' && row.requested_by === ctx.userId)
    let soleReviewer: boolean | null = null
    if (mineWaiting) {
      try { soleReviewer = !(await otherReviewerExists(ctx.orgId, ctx.userId)) } catch { return serverError('Failed to check reviewers') }
    }
    return ok({
      requests: rows.map((row) => ({ ...row, requestedByYou: row.requested_by != null && row.requested_by === ctx.userId })),
      soleReviewer,
    })
  },
})
