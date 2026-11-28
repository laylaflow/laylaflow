import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, SetMcpToolGrantSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { MCP_TOOL_GRANT_LIMIT_PER_SERVER } from '@/services/mcp-server-registry'

const COLUMNS = 'id,server_id,tool_name,enabled,read_only,agent_may_propose,created_at,updated_at'

async function loadServer(id: string, orgId: string) {
  return supabaseAdmin.from(TABLES.mcp_servers).select('id,server_url').eq('id', id).eq('org_id', orgId).maybeSingle()
}

export const { GET, PUT } = createHandlers({
  async GET(_req, ctx, params) {
    const { data: server, error: serverError_ } = await loadServer(params.id, ctx.orgId)
    if (serverError_) return serverError('Failed to load MCP server')
    if (!server) return notFound('MCP server not found')
    const { data, error } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants).select(COLUMNS)
      .eq('server_id', params.id).eq('org_id', ctx.orgId).order('tool_name').limit(MCP_TOOL_GRANT_LIMIT_PER_SERVER)
    if (error) return serverError('Failed to list tool grants')
    return ok({ grants: data ?? [] })
  },

  /** Enable, disable or reclassify one tool. Owner/admin only. Nothing is enabled by default. */
  async PUT(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await readBoundedRequestJson(req, 8 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(SetMcpToolGrantSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const { data: server, error: serverError_ } = await loadServer(params.id, ctx.orgId)
    if (serverError_) return serverError('Failed to load MCP server')
    if (!server) return notFound('MCP server not found')

    const { data: existing, error: countError } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants)
      .select('id,tool_name').eq('server_id', params.id).eq('org_id', ctx.orgId).limit(MCP_TOOL_GRANT_LIMIT_PER_SERVER + 1)
    if (countError) return serverError('Failed to check tool grants')
    const isNew = !(existing ?? []).some((row) => row.tool_name === parsed.data.toolName)
    if (isNew && (existing ?? []).length >= MCP_TOOL_GRANT_LIMIT_PER_SERVER) {
      return badRequest(`A server can have at most ${MCP_TOOL_GRANT_LIMIT_PER_SERVER} tool grants`)
    }

    const { data, error } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants).upsert({
      org_id: ctx.orgId, server_id: params.id, tool_name: parsed.data.toolName,
      enabled: parsed.data.enabled, read_only: parsed.data.readOnly,
      // Always written: re-saving a tool without the flag switches agent proposals off (default deny).
      agent_may_propose: parsed.data.enabled && !parsed.data.readOnly && parsed.data.agentMayPropose,
      server_url: String(server.server_url), created_by: ctx.userId,
    }, { onConflict: 'server_id,tool_name' }).select(COLUMNS).single()
    if (error) return serverError('Failed to save tool grant')
    return ok(data)
  },
})
