import { createHandlers, badRequest, forbidden, notFound, ok, requireOrgRole, serverError, verifyOrgAccess, getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { GovernanceRulesSchema, hasAtLeastOneRule } from '@/services/workflow-governance'
import { z } from 'zod'

/**
 * PATCH/DELETE /api/v1/governance/policies/{id} — mutate or remove one
 * governance policy pack. Owner/admin only. verifyOrgAccess gates the row by
 * the caller's org (the table carries org_id directly), and every follow-up
 * query re-pins org_id — an id alone can never cross the tenant boundary.
 */

const POLICY_BODY_LIMIT = 64 * 1024

const UpdatePolicySchema = z.object({
  name: z.string().trim().min(1, 'Policy name is required').max(200, 'Policy name must be 200 characters or fewer').optional(),
  description: z.string().trim().max(2000, 'Description must be 2000 characters or fewer').optional(),
  rules: GovernanceRulesSchema.refine(
    rules => hasAtLeastOneRule(rules),
    { message: 'Enable at least one rule — a policy pack with every rule off does nothing' },
  ).optional(),
  enabled: z.boolean().optional(),
  /** null moves the pack to org-wide; a string rebinds it to one project; absent leaves the scope untouched. */
  projectId: z.string().min(1).max(200).nullable().optional(),
}).strict()

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const id = params.id
    const resource = await verifyOrgAccess(TABLES.workflow_governance_policies, id, ctx.orgId)
    if (!resource) return notFound('Policy not found')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, POLICY_BODY_LIMIT) } catch { return badRequest('Invalid or oversized JSON body') }

    const parsed = UpdatePolicySchema.safeParse(body)
    if (!parsed.success) return badRequest('Invalid policy payload', parsed.error.issues)

    const patch = parsed.data
    const update: Record<string, unknown> = {}
    if (patch.name !== undefined) update.name = patch.name
    if (patch.description !== undefined) update.description = patch.description
    if (patch.rules !== undefined) update.rules = patch.rules
    if (patch.enabled !== undefined) update.enabled = patch.enabled
    if (patch.projectId !== undefined) {
      if (patch.projectId === null) {
        update.project_id = null
      } else {
        const projectIds = await getOrgProjectIds(ctx.orgId)
        if (!projectIds.includes(patch.projectId)) return forbidden('Project not found in your organization')
        update.project_id = patch.projectId
      }
    }
    if (Object.keys(update).length === 0) return badRequest('Nothing to update')

    // updated_at rides on the table's set_updated_at trigger.
    const { data, error } = await supabaseAdmin
      .from(TABLES.workflow_governance_policies)
      .update(update)
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .select('id,org_id,project_id,name,description,rules,enabled,created_by,created_at,updated_at')
      .single()
    if (error) {
      if (error.code === '23505') return badRequest('A policy with this name already exists at this scope')
      log.error({ error }, 'Failed to update governance policy')
      return serverError('Failed to update governance policy')
    }

    log.info({ policyId: id }, 'Governance policy updated')
    return ok(data)
  },

  async DELETE(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const id = params.id
    const resource = await verifyOrgAccess(TABLES.workflow_governance_policies, id, ctx.orgId)
    if (!resource) return notFound('Policy not found')

    const { error } = await supabaseAdmin
      .from(TABLES.workflow_governance_policies)
      .delete()
      .eq('id', id)
      .eq('org_id', ctx.orgId)
    if (error) {
      log.error({ error }, 'Failed to delete governance policy')
      return serverError('Failed to delete governance policy')
    }

    log.info({ policyId: id }, 'Governance policy deleted')
    return ok({ deleted: true, id })
  },
})

export const { PATCH, DELETE } = handlers
