import { createHandlers, ok, serverError, badRequest, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'
import { redactSensitive } from '@/lib/redaction'

export const { GET } = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const status = new URL(req.url).searchParams.get('status')
    const allowed = new Set(['pending', 'approved', 'rejected', 'expired', 'cancelled'])
    if (status && !allowed.has(status)) return badRequest('Unsupported proposal status')
    // A claimed execution that vanished with its process is ambiguous, not retryable.
    const { error: executionReconcileError } = await supabaseAdmin.rpc('reconcile_stale_agent_action_proposal_executions', { p_org_id: ctx.orgId })
    if (executionReconcileError) return serverError('Could not reconcile interrupted action executions')
    // Reconcile expired pending proposals before listing so the inbox does not
    // keep presenting stale decisions as actionable.
    const now = new Date().toISOString()
    const { error: expiryError } = await supabaseAdmin.from('agent_action_proposals')
      .update({ status: 'expired', updated_at: now })
      .eq('org_id', ctx.orgId).eq('status', 'pending').lte('expires_at', now)
    if (expiryError) return serverError('Could not reconcile expired action proposals')
    let query = supabaseAdmin.from('agent_action_proposals')
      .select('id,org_id,project_id,run_id,requested_by,integration_id,operation,title,summary,action_payload,payload_sha256,status,reviewed_by,self_approved,review_note,reviewed_at,expires_at,execution_status,execution_attempted_at,execution_finished_at,execution_result_code,execution_duration_ms,created_at,updated_at')
      .eq('org_id', ctx.orgId).order('created_at', { ascending: false }).limit(100)
    if (status) query = query.eq('status', status)
    const { data, error } = await query
    if (error) {
      logger.error({ error, orgId: ctx.orgId }, 'Could not load agent action proposals')
      return serverError('Could not load agent action proposals')
    }
    const proposals = data || []
    const proposalIds = proposals.map((proposal) => proposal.id)
    let eventsByProposal = new Map<string, Array<Record<string, unknown>>>()
    if (proposalIds.length) {
      const { data: events, error: eventsError } = await supabaseAdmin.from('agent_action_execution_events')
        .select('id,proposal_id,event_type,payload_sha256,result_code,duration_ms,created_at')
        .eq('org_id', ctx.orgId).in('proposal_id', proposalIds)
        .order('created_at', { ascending: true }).limit(500)
      if (eventsError) {
        logger.error({ error: eventsError, orgId: ctx.orgId }, 'Could not load agent action execution ledger')
        return serverError('Could not load agent action execution history')
      }
      eventsByProposal = new Map<string, Array<Record<string, unknown>>>()
      for (const event of events || []) {
        const key = String(event.proposal_id)
        const existing = eventsByProposal.get(key) || []
        existing.push({ id: event.id, event_type: event.event_type, payload_sha256: event.payload_sha256,
          result_code: event.result_code, duration_ms: event.duration_ms, created_at: event.created_at })
        eventsByProposal.set(key, existing)
      }
    }
    // Only owner/admin reviewers can reach this route. Show a redacted preview
    // and metadata-only execution events; never expose the private payload itself.
    return ok(proposals.map(({ action_payload, ...proposal }) => ({
      ...proposal, action_preview: redactSensitive(action_payload),
      execution_events: eventsByProposal.get(String(proposal.id)) || [],
    })))
  },
})
