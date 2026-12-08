import { NextResponse } from 'next/server'
import { createHandlers, ok, created, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateInput, CreateMcpServerSchema } from '@/lib/validations'
import { assertSafeOutboundUrlResolved, UnsafeUrlError } from '@/lib/url-safety'
import { encryptCredential } from '@/services/credential-vault'
import { readBoundedRequestJson } from '@/services/http-utils'
import {
  MCP_SERVER_LIMIT_PER_ORG, MCP_SERVER_PUBLIC_COLUMNS,
  normalizeMcpServerUrl, toPublicMcpServer, validateMcpAuthShape,
} from '@/services/mcp-server-registry'

// Registry of external MCP servers that this organization lets LaylaFlow call.
// Session-only: the path is not mapped to any API token scope, so service
// tokens are denied by default. Reads never include the stored credential.
export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .select(MCP_SERVER_PUBLIC_COLUMNS)
      .eq('org_id', ctx.orgId)
      .order('updated_at', { ascending: false })
    if (error) return serverError('Failed to fetch MCP servers')
    return ok((data || []).map(row => toPublicMcpServer(row as Record<string, unknown>)))
  },

  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try { body = await readBoundedRequestJson(req, 32 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = validateInput(CreateMcpServerSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const { name, key, description, serverUrl, authType, authHeaderName, secret } = parsed.data

    const shape = validateMcpAuthShape(authType, secret, authHeaderName)
    if ('error' in shape) return badRequest(shape.error)
    const headerName = shape.headerName

    let normalizedUrl: string
    try {
      normalizedUrl = normalizeMcpServerUrl(serverUrl)
      await assertSafeOutboundUrlResolved(normalizedUrl)
    } catch (error) {
      if (error instanceof UnsafeUrlError || (error instanceof Error && /^Server URL/.test(error.message))) {
        return badRequest(error.message)
      }
      return badRequest('Server host could not be verified as a public address')
    }

    const { count, error: countError } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .select('id', { count: 'exact', head: true })
      .eq('org_id', ctx.orgId)
    if (countError) return serverError('Failed to check MCP server limit')
    if ((count ?? 0) >= MCP_SERVER_LIMIT_PER_ORG) return badRequest(`An organization can register at most ${MCP_SERVER_LIMIT_PER_ORG} MCP servers`)

    let encryptedAuth: string | null = null
    if (secret !== undefined) {
      try { encryptedAuth = encryptCredential({ secret }) }
      catch { return serverError('Credential encryption is not configured') }
    }

    const { data, error } = await supabaseAdmin
      .from(TABLES.mcp_servers)
      .insert({
        org_id: ctx.orgId, name, key, description, server_url: normalizedUrl, auth_type: authType,
        auth_header_name: headerName, encrypted_auth: encryptedAuth, created_by: ctx.userId,
      })
      .select(MCP_SERVER_PUBLIC_COLUMNS)
      .single()

    if (error) {
      if (error.code === '23505') return NextResponse.json({ success: false, error: 'An MCP server with this key already exists' }, { status: 409 })
      return serverError('Failed to register MCP server')
    }
    return created(toPublicMcpServer(data as Record<string, unknown>))
  },
})
