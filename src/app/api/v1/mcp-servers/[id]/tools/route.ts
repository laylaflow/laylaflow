import { createHandlers, ok, notFound, serverError, requireOrgRole, rateLimited } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { UnsafeUrlError } from '@/lib/url-safety'
import type { McpServerTarget } from '@/services/mcp-client'
import { resolveMcpTarget, isMcpCredentialFailure, type McpServerAuthRow } from '@/services/mcp-target'
import { checkRateLimit } from '@/services/rate-limiter'
import { listRemoteTools, McpClientError } from '@/services/mcp-client'

/**
 * POST discovers the tools a registered MCP server offers. It makes an outbound request, so
 * it is owner/admin only and rate limited. It never calls a tool. Not reachable with service
 * API tokens (no token scope maps to this path).
 */
export const { POST } = createHandlers({
  async POST(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const rate = await checkRateLimit(`mcp-discover:${ctx.userId}`, 10, 60_000)
    if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))

    const { data, error } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .select('id,server_url,auth_type,auth_header_name,encrypted_auth,status')
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (error) return serverError('Failed to load MCP server')
    if (!data) return notFound('MCP server not found')
    if (data.status !== 'active') return ok({ reachable: false, error: 'This MCP server is disabled', tools: [] })

    let target: McpServerTarget
    try { target = await resolveMcpTarget(ctx.orgId, data as unknown as McpServerAuthRow) }
    catch (error) {
      if (isMcpCredentialFailure(error)) return ok({ reachable: false, error: error.message, tools: [] })
      return serverError('Stored credential could not be read. Re-enter it and try again.')
    }

    try {
      const tools = await listRemoteTools(target)
      return ok({ reachable: true, tools })
    } catch (error) {
      // Messages from McpClientError and UnsafeUrlError are written by us and contain no secrets.
      if (error instanceof McpClientError || error instanceof UnsafeUrlError) {
        return ok({ reachable: false, error: error.message, tools: [] })
      }
      return ok({ reachable: false, error: 'Could not connect to the MCP server', tools: [] })
    }
  },
})
