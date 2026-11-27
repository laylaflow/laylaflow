import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { requeue } from '@/services/queue-manager'
import { requestLogger } from '@/lib/logger'

const SAFE_RETRY_NODE_TYPES = new Set([
  'manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger',
  'condition', 'transform', 'output', 'notification',
])

const handlers = createHandlers({
  async POST(_req, ctx, params) {
    const log = requestLogger(_req, ctx)
    if (ctx.apiTokenId) return forbidden('Office run retries require an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const { data: run, error: runError } = await supabaseAdmin.from('virtual_office_runs')
      .select('id,org_id,status')
      .eq('id', params.runId).eq('org_id', ctx.orgId).maybeSingle()
    if (runError) {
      log.error({ error: runError, runId: params.runId }, 'Office run retry lookup failed')
      return serverError('Could not load office run')
    }
    if (!run) return notFound('Office run not found')
    if (run.status !== 'failed') return badRequest('Only failed office runs can be retried. Unknown provider outcomes must be reconciled, not replayed.')

    const { data: unsafeSteps, error: stepsError } = await supabaseAdmin.from('virtual_office_run_steps')
      .select('node_id,node_type,status')
      .eq('run_id', params.runId).eq('org_id', ctx.orgId)
      .in('status', ['running', 'waiting_approval'])
    if (stepsError) {
      log.error({ error: stepsError, runId: params.runId }, 'Office run retry checkpoint lookup failed')
      return serverError('Could not validate office run checkpoints')
    }
    if ((unsafeSteps || []).length > 0) {
      return badRequest('This run has an unfinished or approval-waiting node and cannot be safely replayed.')
    }

    const { data: failedSteps, error: failedLookupError } = await supabaseAdmin.from('virtual_office_run_steps')
      .select('node_id,node_type')
      .eq('run_id', params.runId).eq('org_id', ctx.orgId).eq('status', 'failed')
    if (failedLookupError) {
      log.error({ error: failedLookupError, runId: params.runId }, 'Office run failed-step lookup failed')
      return serverError('Could not validate failed office nodes')
    }
    if (!failedSteps || failedSteps.length === 0) {
      return badRequest('No checkpointed failed node was found. This run cannot be safely replayed.')
    }
    const unsafe = failedSteps.find(step => !SAFE_RETRY_NODE_TYPES.has(String(step.node_type)))
    if (unsafe) {
      return badRequest(`Node "${unsafe.node_id}" (${unsafe.node_type}) may have produced an external side effect. Start a new run after verifying its outcome instead of replaying it.`)
    }

    const { data: queued, error: updateError } = await supabaseAdmin.from('virtual_office_runs')
      .update({
        status: 'queued',
        current_node_id: null,
        error_code: null,
        error_message: null,
        finished_at: null,
        worker_id: null,
        lease_token: null,
        lease_expires_at: null,
      })
      .eq('id', params.runId).eq('org_id', ctx.orgId).eq('status', 'failed')
      .select('id').maybeSingle()
    if (updateError) {
      log.error({ error: updateError, runId: params.runId }, 'Office run retry state transition failed')
      return serverError('Could not queue office run retry')
    }
    if (!queued) return badRequest('Office run state changed. Refresh before retrying.')

    try {
      await requeue('virtual-office-executions', `office-${params.runId}`, { runId: params.runId, orgId: ctx.orgId })
    } catch (error) {
      // The queued database row is authoritative. The worker recovery sweep
      // republishes it using the deterministic queue ID.
      log.error({ error, runId: params.runId }, 'Office retry queue publication failed; recovery will republish')
    }
    return ok({ runId: params.runId, status: 'queued' }, 202)
  },
})
export const { POST } = handlers
