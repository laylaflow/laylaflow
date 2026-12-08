import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import { otherReviewerExists } from '@/services/mcp-reviewers'

export const PENDING_MCP_RUNS_LIST_LIMIT = 20
const PREVIEW_CHARS = 800

/**
 * Owner/admin only: runs that an MCP client asked for and that wait for a decision. Shows the
 * workflow, the token and a redacted, truncated preview of the input so a reviewer can judge it.
 */
export const { GET } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const { data, count, error } = await supabaseAdmin.from(TABLES.mcp_run_requests)
      .select('id,workflow_id,api_token_id,trigger_data,requested_by,created_at,expires_at', { count: 'exact' })
      .eq('org_id', ctx.orgId).eq('status', 'pending').gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(PENDING_MCP_RUNS_LIST_LIMIT)
    if (error) return serverError('Failed to load run requests')
    const rows = Array.isArray(data) ? data : []

    const lookup = async (table: typeof TABLES.workflows | typeof TABLES.api_tokens, ids: string[]) => {
      const names = new Map<string, string>()
      if (ids.length === 0) return { names, failed: false }
      const query = table === TABLES.workflows
        ? supabaseAdmin.from(TABLES.workflows).select('id,name').in('id', ids)
        : supabaseAdmin.from(TABLES.api_tokens).select('id,name').eq('org_id', ctx.orgId).in('id', ids)
      const { data: found, error: lookupError } = await query
      if (lookupError) return { names, failed: true }
      for (const row of found ?? []) names.set(String(row.id), String(row.name ?? ''))
      return { names, failed: false }
    }
    const workflows = await lookup(TABLES.workflows, [...new Set(rows.map((row) => String(row.workflow_id)))])
    const tokens = await lookup(TABLES.api_tokens, [...new Set(rows.map((row) => String(row.api_token_id)))])
    if (workflows.failed || tokens.failed) return serverError('Failed to load run requests')

    const mine = rows.some((row) => row.requested_by != null && row.requested_by === ctx.userId)
    let soleReviewer: boolean | null = null
    if (mine) {
      try { soleReviewer = !(await otherReviewerExists(ctx.orgId, ctx.userId)) } catch { return serverError('Failed to check reviewers') }
    }

    return ok({
      soleReviewer,
      count: typeof count === 'number' ? count : rows.length,
      items: rows.map((row) => {
        const full = JSON.stringify(redactSensitive(row.trigger_data ?? {}))
        return {
          id: String(row.id), workflowId: String(row.workflow_id), workflowName: workflows.names.get(String(row.workflow_id)) || 'Workflow',
          tokenName: tokens.names.get(String(row.api_token_id)) || 'Service token',
          inputPreview: full.length > PREVIEW_CHARS ? `${full.slice(0, PREVIEW_CHARS)}…` : full,
          inputTruncated: full.length > PREVIEW_CHARS,
          requestedByYou: row.requested_by != null && row.requested_by === ctx.userId,
          createdAt: String(row.created_at), expiresAt: String(row.expires_at),
        }
      }),
    })
  },
})
