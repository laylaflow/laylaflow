import { createHash, randomBytes } from 'node:crypto'
import { createHandlers, ok, created, badRequest, serverError, requireOrgRole, getOrgProjectIds } from '@/lib/api-handler'
import { writeDomainAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCES } from '@/services/audit-domain-events'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { API_TOKEN_SCOPES, validateMcpExecuteGrant } from '@/lib/api-token-scopes'

export const { GET, POST } = createHandlers({
  async GET(_req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data, error } = await supabaseAdmin.from(TABLES.api_tokens)
      .select('id,name,token_prefix,scopes,expires_at,last_used_at,revoked_at,created_at,user_id,mcp_runs_need_approval')
      .eq('org_id', ctx.orgId).order('created_at', { ascending: false }).limit(100)
    if (error) return serverError('Could not load service tokens')
    return ok(data || [])
  },
  async POST(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: Record<string, unknown>
    try { body = await req.json() as Record<string, unknown> } catch { return badRequest('Request body must be valid JSON') }
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name.length < 2 || name.length > 80) return badRequest('Token name must contain 2–80 characters')
    const scopes = body.scopes
    if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > 20 || scopes.some(scope => typeof scope !== 'string' || !API_TOKEN_SCOPES.includes(scope as typeof API_TOKEN_SCOPES[number]))) {
      return badRequest('Choose between 1 and 20 supported scopes')
    }
    const grantedScopes = [...new Set(scopes as string[])]
    const grant = validateMcpExecuteGrant(grantedScopes, body.mcpWorkflowIds)
    if ('error' in grant) return badRequest(grant.error)
    const mcpWorkflowIds = grant.workflowIds
    if (body.mcpRunsNeedApproval !== undefined && typeof body.mcpRunsNeedApproval !== 'boolean') return badRequest('mcpRunsNeedApproval must be true or false')
    if (body.mcpRunsNeedApproval !== undefined && mcpWorkflowIds.length === 0) return badRequest('mcpRunsNeedApproval requires the mcp:execute scope')
    // New tokens that can run workflows need approval unless the admin turns it off explicitly.
    const runsNeedApproval = body.mcpRunsNeedApproval === undefined ? true : body.mcpRunsNeedApproval
    if (mcpWorkflowIds.length > 0) {
      const projectIds = await getOrgProjectIds(ctx.orgId)
      const { data: owned, error: ownedError } = projectIds.length === 0
        ? { data: [], error: null }
        : await supabaseAdmin.from(TABLES.workflows).select('id').in('id', mcpWorkflowIds).in('project_id', projectIds)
      if (ownedError) return serverError('Could not verify workflows')
      if ((owned || []).length !== mcpWorkflowIds.length) return badRequest('One or more workflows were not found in your organization')
    }
    const expiryDays = Number(body.expiryDays ?? 90)
    if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 365) return badRequest('expiryDays must be an integer from 1 to 365')
    const token = `lf_live_${randomBytes(32).toString('base64url')}`
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString()
    const { data, error } = await supabaseAdmin.from(TABLES.api_tokens).insert({
      org_id: ctx.orgId, user_id: ctx.userId, name, token_prefix: token.slice(0, 16),
      token_hash: tokenHash, scopes: grantedScopes, expires_at: expiresAt,
      // Only written when used, so tokens without MCP execution never depend on the 0056 column.
      ...(mcpWorkflowIds.length > 0 ? { mcp_allowed_workflow_ids: mcpWorkflowIds, mcp_runs_need_approval: runsNeedApproval } : {}),
    }).select('id,name,token_prefix,scopes,expires_at,created_at,mcp_runs_need_approval').single()
    if (error || !data) return serverError('Could not create service token')
    // Structured audit event. Deliberately minimal metadata: the raw token
    // must never appear here (or anywhere but the one-time response below).
    await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.API_TOKEN_CREATED, AUDIT_RESOURCES.API_TOKEN, data.id, {
      name,
      scopes: grantedScopes,
      expiresAt,
    })
    return created({ ...data, token, warning: 'Copy this token now. It cannot be displayed again.' })
  },
})
