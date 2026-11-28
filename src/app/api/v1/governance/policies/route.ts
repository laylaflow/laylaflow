import { createHandlers, badRequest, created, forbidden, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { GovernanceRulesSchema, hasAtLeastOneRule } from '@/services/workflow-governance'
import { z } from 'zod'

/**
 * /api/v1/governance/policies — organization policy packs (portfolio
 * governance). A pack is a named, strictly-typed rules object scoped either
 * org-wide (projectId omitted/null) or to one project of the org. The
 * portfolio scan (GET /api/v1/workflows/portfolio) evaluates every enabled
 * pack against every workflow in scope and reports violations; the publish
 * gate keeps enforcing per-draft requirements independently.
 *
 * Writes are owner/admin only (governance is a tenant-level decision);
 * reads are member and above. API tokens are denied by default — the
 * api-token scope map has no entry for this namespace, so
 * requiredApiTokenScope returns null and the handler fails closed.
 */

const POLICY_BODY_LIMIT = 64 * 1024

const CreatePolicySchema = z.object({
  name: z.string().trim().min(1, 'Policy name is required').max(200, 'Policy name must be 200 characters or fewer'),
  description: z.string().trim().max(2000, 'Description must be 2000 characters or fewer').default(''),
  /** Omit or null for an org-wide policy; a string binds the pack to one project. */
  projectId: z.string().min(1).max(200).nullish(),
  rules: GovernanceRulesSchema.refine(
    rules => hasAtLeastOneRule(rules),
    { message: 'Enable at least one rule — a policy pack with every rule off does nothing' },
  ),
}).strict()

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    const { data, error } = await supabaseAdmin
      .from(TABLES.workflow_governance_policies)
      .select('id,org_id,project_id,name,description,rules,enabled,created_by,created_at,updated_at')
      .eq('org_id', ctx.orgId)
      .order('created_at', { ascending: false })
    if (error) {
      log.error({ error }, 'Failed to fetch governance policies')
      return serverError('Failed to fetch governance policies')
    }
    return ok(data || [])
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    try {
      const limit = await checkRateLimit(`governance-policy-write:${ctx.userId}`, 20, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Policy management is temporarily unavailable')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, POLICY_BODY_LIMIT) } catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = CreatePolicySchema.safeParse(body)
    if (!parsed.success) return badRequest('Invalid policy payload', parsed.error.issues)

    const { name, description, projectId } = parsed.data

    let resolvedProjectId: string | null = null
    if (projectId != null) {
      const projectIds = await getOrgProjectIds(ctx.orgId)
      if (!projectIds.includes(projectId)) return forbidden('Project not found in your organization')
      resolvedProjectId = projectId
    }

    const { data, error } = await supabaseAdmin
      .from(TABLES.workflow_governance_policies)
      .insert({
        org_id: ctx.orgId,
        project_id: resolvedProjectId,
        name,
        description,
        rules: parsed.data.rules,
        enabled: true,
        created_by: ctx.userId,
      })
      .select('id,org_id,project_id,name,description,rules,enabled,created_by,created_at,updated_at')
      .single()
    if (error) {
      // The unique (org, scope, name) index keeps policy names unambiguous
      // per scope; surface that case as a 400 instead of a 500.
      if (error.code === '23505') return badRequest('A policy with this name already exists at this scope')
      log.error({ error }, 'Failed to create governance policy')
      return serverError('Failed to create governance policy')
    }

    log.info({ policyId: data.id, scope: resolvedProjectId ? 'project' : 'org' }, 'Governance policy created')
    return created(data)
  },
})

export const { GET, POST } = handlers
