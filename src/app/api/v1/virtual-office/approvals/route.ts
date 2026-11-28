import { createHandlers, ok, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/virtual-office/approvals
 *
 * Returns pending agent action proposals for the org — the "items
 * waiting at the manager's desk" for sign-off. Each proposal includes
 * the agent run's model, the action title/summary, and the draft
 * payload the agent prepared.
 *
 * Owner/admin only — reviewing proposals is a management action.
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    const { data, error } = await supabaseAdmin
      .from(TABLES.agent_action_proposals)
      .select(`
        id, org_id, project_id, run_id, requested_by, integration_id,
        credential_id, operation, title, summary, action_payload, payload_sha256,
        status, expires_at, created_at, escalated_at, escalation_outcome,
        agent_runs!inner(model, provider, status)
      `)
      .eq('org_id', ctx.orgId)
      .eq('status', 'pending')
      // Expiry is applied lazily elsewhere; do not list proposals that can no longer be approved.
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order('created_at', { ascending: false })
      .limit(50)

    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to load office approvals')
      return serverError('Failed to load pending approvals')
    }

    const approvals = (data || []).map((row: Record<string, unknown>) => {
      const agentRun = row.agent_runs as Record<string, unknown> | null
      return {
        id: String(row.id),
        runId: String(row.run_id),
        integrationId: String(row.integration_id),
        operation: String(row.operation),
        title: String(row.title),
        summary: String(row.summary),
        actionPayload: row.action_payload,
        payloadSha256: typeof row.payload_sha256 === 'string' ? row.payload_sha256 : null,
        status: String(row.status),
        expiresAt: row.expires_at ? String(row.expires_at) : null,
        createdAt: String(row.created_at),
        overdue: row.escalation_outcome === 'reminded',
        escalatedAt: row.escalated_at ? String(row.escalated_at) : null,
        agentModel: String(agentRun?.model || ''),
        agentProvider: String(agentRun?.provider || ''),
        agentStatus: String(agentRun?.status || ''),
      }
    })

    log.info({ count: approvals.length }, 'Office approvals loaded')
    return ok({ approvals, count: approvals.length })
  },
})

export const { GET } = handlers
