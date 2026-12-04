import { createHandlers, badRequest, ok, requireOrgRole, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * GET /api/v1/ai/decisions — the deterministic-replacement inbox. Lists the
 * repeating-decision proposals the sweep filed for this organization, newest
 * first. Reads are member and above; applying is owner/admin via the apply
 * route, and the proposals table itself is service-role only.
 */

const PROPOSAL_STATUSES = ['pending', 'applied', 'dismissed', 'stale', 'expired'] as const

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    const url = new URL(req.url)
    const statusParam = url.searchParams.get('status') || 'pending'
    if (!(PROPOSAL_STATUSES as readonly string[]).includes(statusParam)) {
      return badRequest(`Unknown status filter "${statusParam}"`)
    }

    const { data, error } = await supabaseAdmin
      .from(TABLES.ai_decision_proposals)
      .select('id, org_id, project_id, workflow_id, node_id, node_label, node_type, decision_value, decision_fingerprint, suggested_output, occurrences, window_total, base_workflow_version, status, estimated_tokens_per_run, applied_version, applied_at, created_at, expires_at, workflows(name)')
      .eq('org_id', ctx.orgId)
      .eq('status', statusParam)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) {
      log.error({ error }, 'Failed to fetch decision proposals')
      return serverError('Failed to fetch decision proposals')
    }

    const proposals = (data || []).map((row: Record<string, unknown>) => ({
      ...row,
      workflowName: String((row.workflows as Record<string, unknown> | null)?.name || row.workflow_id),
    }))
    return ok(proposals)
  },
})

export const { GET } = handlers
