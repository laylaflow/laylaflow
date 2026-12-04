import { createHandlers, badRequest, notFound, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'
import { writeAuditLog } from '@/services/audit-log'

/**
 * POST /api/v1/ai/decisions/{id}/apply — pin the offered decision on the AI
 * step. Owner/admin only; the fencing, validation and the JSON edit all live
 * in the apply_ai_decision_proposal RPC (migration 0220): a workflow edited
 * since the scan is marked stale instead of patched, and the node is
 * re-verified as the scanned AI step without an existing pin.
 */

const BODY_LIMIT = 4 * 1024

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    try { await readBoundedRequestJson(req, BODY_LIMIT) } catch { /* empty or invalid body is fine */ }

    const id = params.id
    const { data: existing } = await supabaseAdmin
      .from(TABLES.ai_decision_proposals)
      .select('id, org_id, workflow_id, node_id, node_label, status, decision_value, occurrences, window_total')
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (!existing) return notFound('Decision proposal not found')
    const proposal = existing as Record<string, unknown>
    if (proposal.status !== 'pending') return badRequest(`This proposal is ${String(proposal.status)} and can no longer be applied`)

    const { data, error } = await supabaseAdmin.rpc('apply_ai_decision_proposal', {
      p_proposal_id: id,
      p_org_id: ctx.orgId,
      p_actor_id: ctx.userId,
    })
    if (error) {
      log.error({ error, proposalId: id }, 'Failed to apply decision proposal')
      return serverError('Failed to apply the deterministic replacement')
    }
    const verdict = (data ?? {}) as Record<string, unknown>
    if (verdict.error) {
      const reason = String(verdict.error)
      if (reason === 'actor_forbidden') return badRequest('Only organization owners and admins can apply a replacement')
      if (reason === 'proposal_not_found') return notFound('Decision proposal not found')
      if (reason === 'workflow_changed' || reason === 'node_changed') {
        // The RPC already flipped the proposal to stale; surface it plainly.
        return badRequest('The workflow changed since this suggestion was made — it was marked stale. Run a new scan to refresh it.')
      }
      if (reason === 'proposal_expired') return badRequest('This suggestion expired. A new scan will recreate it if the pattern still holds.')
      if (reason === 'already_deterministic' || reason === 'node_changed') return badRequest('This step already runs deterministically')
      return badRequest(`Could not apply the replacement (${reason})`)
    }

    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: 'ai_decision_proposal.applied',
        resourceType: 'workflow',
        resourceId: String(proposal.workflow_id),
        metadata: {
          proposalId: id,
          nodeId: proposal.node_id,
          nodeLabel: proposal.node_label,
          occurrences: proposal.occurrences,
          windowTotal: proposal.window_total,
          appliedVersion: verdict.version ?? null,
        },
      })
    } catch (auditError) {
      log.warn({ auditError, proposalId: id }, 'Failed to write the decision proposal audit record')
    }

    log.info({ proposalId: id, version: verdict.version }, 'Decision proposal applied')
    return ok({ applied: true, version: verdict.version ?? null, alreadyApplied: verdict.already_applied === true })
  },
})

export const { POST } = handlers
