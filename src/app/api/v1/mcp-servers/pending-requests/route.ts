import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { otherReviewerExists } from '@/services/mcp-reviewers'

/** How many waiting requests are listed. The count is always exact; the list is just the newest. */
export const PENDING_MCP_REQUESTS_LIST_LIMIT = 20

/**
 * Owner/admin only: the MCP tool call requests that are waiting for a decision right now, across
 * every server in the organization. It powers the sidebar badge and the Approvals inbox card.
 * Deliberately returns NO arguments: reviewers read and decide on the MCP Servers page, where the
 * exact arguments are shown. Requests past their deadline are not counted.
 */
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const { data, count, error } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests)
      .select('id,server_id,tool_name,proposed_by_agent_run_id,requested_by,created_at,expires_at', { count: 'exact' })
      .eq('org_id', ctx.orgId).eq('status', 'pending').gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(PENDING_MCP_REQUESTS_LIST_LIMIT)
    if (error) return serverError('Failed to load pending requests')

    const rows = Array.isArray(data) ? data : []
    const serverIds = [...new Set(rows.map((row) => String(row.server_id)))]
    const names = new Map<string, string>()
    if (serverIds.length > 0) {
      const { data: servers, error: serverError_ } = await supabaseAdmin.from(TABLES.mcp_servers)
        .select('id,name').eq('org_id', ctx.orgId).in('id', serverIds)
      if (serverError_) return serverError('Failed to load MCP servers')
      for (const server of servers ?? []) names.set(String(server.id), String(server.name ?? 'MCP server'))
    }

    // Only worth a lookup when the viewer queued something that is waiting.
    const mine = rows.some((row) => row.requested_by != null && row.requested_by === ctx.userId)
    let soleReviewer: boolean | null = null
    if (mine) {
      try { soleReviewer = !(await otherReviewerExists(ctx.orgId, ctx.userId)) } catch { return serverError('Failed to check reviewers') }
    }

    return ok({
      soleReviewer,
      count: typeof count === 'number' ? count : rows.length,
      items: rows.map((row) => ({
        id: String(row.id), serverId: String(row.server_id), serverName: names.get(String(row.server_id)) ?? 'MCP server',
        toolName: String(row.tool_name), proposedByAgent: row.proposed_by_agent_run_id != null,
        requestedByYou: row.requested_by != null && row.requested_by === ctx.userId,
        createdAt: String(row.created_at), expiresAt: String(row.expires_at),
      })),
    })
  },
})
