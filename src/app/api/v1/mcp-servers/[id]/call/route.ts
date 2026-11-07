import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, rateLimited, forbidden } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CallMcpToolSchema } from '@/lib/validations'
import { UnsafeUrlError } from '@/lib/url-safety'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { callRemoteTool, McpClientError } from '@/services/mcp-client'
import { decideRemoteToolCall, hashMcpArguments, MCP_CALL_ARGS_MAX_BYTES, MCP_REQUEST_TTL_MS, type McpToolGrantRow } from '@/services/mcp-server-registry'

/**
 * POST calls one tool on a registered MCP server. Default deny: the tool needs an enabled grant
 * made by an admin for the server's current URL. Read-only tools run now; other enabled tools
 * are queued as a request that an owner/admin must approve before anything is sent. Session users with owner/admin role only;
 * not reachable with service API tokens.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson(req, MCP_CALL_ARGS_MAX_BYTES + 4096) } catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = validateInput(CallMcpToolSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    if (Buffer.byteLength(JSON.stringify(parsed.data.arguments), 'utf8') > MCP_CALL_ARGS_MAX_BYTES) return badRequest('Tool arguments are too large')

    const rate = await checkRateLimit(`mcp-call:${ctx.userId}`, 30, 60_000)
    if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))

    const { data: server, error } = await supabaseAdmin.from(TABLES.mcp_servers)
      .select('id,server_url,auth_type,auth_header_name,encrypted_auth,status')
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to load MCP server')
    if (!server) return notFound('MCP server not found')

    const { data: grant, error: grantError } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants)
      .select('enabled,read_only,server_url')
      .eq('server_id', params.id).eq('org_id', ctx.orgId).eq('tool_name', parsed.data.toolName).maybeSingle()
    if (grantError) return serverError('Failed to check tool grant')

    const decision = decideRemoteToolCall(String(server.status), String(server.server_url), (grant as McpToolGrantRow | null) ?? null)
    if (decision.allow === false) return decision.status === 409 ? badRequest(decision.message) : forbidden(decision.message)

    if (decision.allow === 'approval') {
      // Not read-only: queue the exact call for review. Nothing is sent to the server now.
      const argumentsSha256 = hashMcpArguments(parsed.data.arguments)
      const { data: created, error: createError } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests).insert({
        org_id: ctx.orgId, server_id: params.id, tool_name: parsed.data.toolName, arguments: parsed.data.arguments,
        arguments_sha256: argumentsSha256, server_url: String(server.server_url), requested_by: ctx.userId,
        expires_at: new Date(Date.now() + MCP_REQUEST_TTL_MS).toISOString(),
      }).select('id,status,expires_at').single()
      if (createError?.code === '23505') {
        const { data: existing } = await supabaseAdmin.from(TABLES.mcp_tool_call_requests).select('id,status,expires_at')
          .eq('server_id', params.id).eq('org_id', ctx.orgId).eq('tool_name', parsed.data.toolName)
          .eq('arguments_sha256', argumentsSha256).eq('status', 'pending').maybeSingle()
        if (existing) return ok({ toolName: parsed.data.toolName, approvalRequired: true, requestId: existing.id, status: existing.status, expiresAt: existing.expires_at })
      }
      if (createError || !created) return serverError('Could not queue the tool call for approval')
      return ok({ toolName: parsed.data.toolName, approvalRequired: true, requestId: created.id, status: created.status, expiresAt: created.expires_at })
    }

    let secret: string | null = null
    if (server.auth_type !== 'none') {
      try {
        const decrypted = await decryptCredentialAsync(String(server.encrypted_auth))
        secret = typeof decrypted.secret === 'string' ? decrypted.secret : null
      } catch { return serverError('Stored credential could not be read. Re-enter it and try again.') }
    }

    try {
      const result = await callRemoteTool({
        url: String(server.server_url),
        authType: server.auth_type as 'none' | 'bearer_token' | 'api_key',
        authHeaderName: (server.auth_header_name as string | null) ?? null,
        secret,
      }, parsed.data.toolName, parsed.data.arguments)
      return ok({ toolName: parsed.data.toolName, ...result })
    } catch (e) {
      const message = e instanceof McpClientError || e instanceof UnsafeUrlError ? e.message : 'Could not call the MCP server'
      return ok({ toolName: parsed.data.toolName, isError: true, text: message, truncated: false })
    }
  },
})
