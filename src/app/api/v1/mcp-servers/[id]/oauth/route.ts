import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole, rateLimited } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { mcpOAuthCookieOptions, mcpOAuthRedirectUri } from '@/lib/mcp-oauth-cookie'
import { validateInput } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { defaultFlowDeps, McpOAuthFlowError, startMcpOAuth } from '@/services/mcp-oauth-flow'
import { checkRateLimit } from '@/services/rate-limiter'

/**
 * The organization-level OAuth connection of one MCP server. Session-only (no API token scope maps
 * here). GET shows the status (never a token). POST starts the sign-in, DELETE disconnects.
 * Only an owner or admin may connect or disconnect.
 */
const ConnectSchema = z.object({
  clientId: z.string().trim().min(1).max(512).optional(),
  clientSecret: z.string().min(1).max(512).optional(),
}).strict().refine((v) => v.clientSecret === undefined || v.clientId !== undefined, { message: 'A client secret needs a client ID' })

export const { GET, POST, DELETE } = createHandlers({
  async GET(_req, ctx, params) {
    const { data: server } = await supabaseAdmin.from(TABLES.mcp_servers).select('id,auth_type').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (!server) return notFound('MCP server not found')
    const { data } = await supabaseAdmin.from(TABLES.mcp_oauth_connections).select('status,issuer,connected_at,connected_by').eq('server_id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (!data) return ok({ connected: false, status: 'not_connected' })
    let issuerHost = ''
    try { issuerHost = new URL(String(data.issuer)).host } catch { /* ignore */ }
    return ok({ connected: data.status === 'connected', status: data.status, issuerHost, connectedAt: data.connected_at, connectedByYou: data.connected_by === ctx.userId })
  },

  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const rate = await checkRateLimit(`mcp-oauth-start:${ctx.userId}`, 10, 60_000)
    if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))

    let body: unknown = {}
    try { const text = await readBoundedRequestJson(req, 8 * 1024).catch(() => ({})); body = text } catch { return badRequest('Invalid JSON body') }
    const parsed = validateInput(ConnectSchema, body ?? {})
    if ('error' in parsed) return badRequest(parsed.error)

    const redirectUri = mcpOAuthRedirectUri()
    if (!redirectUri) return serverError('The app address is not configured (NEXT_PUBLIC_APP_URL), so sign-in cannot return here')

    try {
      const started = await startMcpOAuth({
        orgId: ctx.orgId, userId: ctx.userId, serverId: params.id, redirectUri,
        manualClient: parsed.data.clientId ? { clientId: parsed.data.clientId, clientSecret: parsed.data.clientSecret ?? null } : null,
      }, defaultFlowDeps())
      const response = ok({ authorizationUrl: started.authorizationUrl, issuerHost: started.issuerHost }) as NextResponse
      response.cookies.set({ ...mcpOAuthCookieOptions(), value: started.state })
      return response
    } catch (error) {
      if (error instanceof McpOAuthFlowError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
      return serverError('Could not start the sign-in')
    }
  },

  async DELETE(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data: server } = await supabaseAdmin.from(TABLES.mcp_servers).select('id').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (!server) return notFound('MCP server not found')
    // Pending sign-ins go too, so a half-finished attempt cannot reconnect after a disconnect.
    await supabaseAdmin.from(TABLES.mcp_oauth_sessions).delete().eq('server_id', params.id).eq('org_id', ctx.orgId)
    const { error } = await supabaseAdmin.from(TABLES.mcp_oauth_connections).delete().eq('server_id', params.id).eq('org_id', ctx.orgId)
    if (error) return serverError('Failed to disconnect')
    return ok({ connected: false })
  },
})
