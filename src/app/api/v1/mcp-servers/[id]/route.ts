import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, UpdateMcpServerSchema } from '@/lib/validations'
import { assertSafeOutboundUrlResolved, UnsafeUrlError } from '@/lib/url-safety'
import { encryptCredential } from '@/services/credential-vault'
import { readBoundedRequestJson } from '@/services/http-utils'
import { MCP_SERVER_PUBLIC_COLUMNS, planMcpServerUpdate, toPublicMcpServer, type McpAuthType } from '@/services/mcp-server-registry'

export const { GET, PATCH, DELETE } = createHandlers({
  async GET(_req, ctx, params) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .select(MCP_SERVER_PUBLIC_COLUMNS)
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (error) return serverError('Failed to fetch MCP server')
    if (!data) return notFound('MCP server not found')
    return ok(toPublicMcpServer(data as Record<string, unknown>))
  },

  async PATCH(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson(req, 32 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = validateInput(UpdateMcpServerSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    if (Object.keys(parsed.data).length === 0) return badRequest('No valid fields to update')

    // The stored credential is never selected here: its presence follows auth_type (database constraint).
    const { data: current, error: currentError } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .select('id,server_url,auth_type,auth_header_name')
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (currentError) return serverError('Failed to load MCP server')
    if (!current) return notFound('MCP server not found')

    const plan = planMcpServerUpdate(
      { server_url: String(current.server_url), auth_type: current.auth_type as McpAuthType, auth_header_name: (current.auth_header_name as string | null) ?? null },
      parsed.data,
    )
    if ('error' in plan) return badRequest(plan.error)

    const update: Record<string, unknown> = { ...plan.fields }
    if (typeof update.server_url === 'string') {
      try { await assertSafeOutboundUrlResolved(update.server_url) }
      catch (error) {
        return badRequest(error instanceof UnsafeUrlError ? error.message : 'Server host could not be verified as a public address')
      }
    }
    if (plan.newSecret !== undefined) {
      try { update.encrypted_auth = encryptCredential({ secret: plan.newSecret }) }
      catch { return serverError('Credential encryption is not configured') }
    } else if (plan.clearSecret) {
      update.encrypted_auth = null
    }
    if (Object.keys(update).length === 0) return badRequest('No valid fields to update')

    const { data, error } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .update(update)
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .select(MCP_SERVER_PUBLIC_COLUMNS)
      .maybeSingle()
    if (error) return serverError('Failed to update MCP server')
    if (!data) return notFound('MCP server not found')
    // Tool grants were made for the old URL. They are already void at call time (the grant
    // records its URL); remove them so the admin has to review the tools again.
    if (update.server_url !== undefined) {
      await supabaseAdmin.from(TABLES.mcp_server_tool_grants).delete().eq('server_id', params.id).eq('org_id', ctx.orgId)
    }
    return ok(toPublicMcpServer(data as Record<string, unknown>))
  },

  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const { data, error } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .delete()
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .select('id')
      .maybeSingle()
    if (error) return serverError('Failed to delete MCP server')
    if (!data) return notFound('MCP server not found')
    return ok(data)
  },
})
