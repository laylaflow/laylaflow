import { createHandlers, ok, notFound, badRequest, serverError, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decodeSensitiveField } from '@/services/data-encryption'
import logger from '@/lib/logger'

const AMBIGUOUS_CODES = new Set(['PROVIDER_OUTCOME_UNKNOWN', 'EXECUTION_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE'])
const FINAL_DECISIONS = new Set(['confirmed_succeeded', 'confirmed_not_performed'])

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const execution = await verifyOrgAccess(TABLES.executions, params.id, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    const { data: nodes, error: nodeError } = await supabaseAdmin
      .from(TABLES.node_executions)
      .select('id, node_id, node_type, status, error, started_at, finished_at')
      .eq('execution_id', params.id)
      .in('status', ['error', 'timeout'])
    if (nodeError) throw nodeError

    // Node error objects are sealed at rest; decode before the ambiguity checks.
    const decodedNodes = (nodes || []).map((node: Record<string, unknown>) => ({
      ...node,
      error: decodeSensitiveField('node_executions', 'error', node.error),
    }))
    const ambiguous = decodedNodes.filter((node: Record<string, unknown>) => {
      const error = node.error && typeof node.error === 'object' ? node.error as Record<string, unknown> : {}
      return AMBIGUOUS_CODES.has(String(error.code || ''))
    })
    const ids = ambiguous.map((node: Record<string, unknown>) => String(node.id))
    const { data: events, error: eventError } = ids.length
      ? await supabaseAdmin.from('provider_action_reconciliation_events')
          .select('node_execution_id, decision, provider_reference, actor_id, created_at')
          .eq('execution_id', params.id).eq('org_id', ctx.orgId).in('node_execution_id', ids)
          .order('created_at', { ascending: true })
      : { data: [], error: null }
    if (eventError) throw eventError

    return ok({
      executionId: params.id,
      executionStatus: execution.status,
      automaticResume: false,
      actions: ambiguous.map((node: Record<string, unknown>) => {
        const error = node.error && typeof node.error === 'object' ? node.error as Record<string, unknown> : {}
        const history = (events || []).filter((event: Record<string, unknown>) => String(event.node_execution_id) === String(node.id))
        const finalEvent = [...history].reverse().find((event: Record<string, unknown>) => FINAL_DECISIONS.has(String(event.decision)))
        return {
          nodeExecutionId: node.id,
          nodeId: node.node_id,
          nodeType: node.node_type,
          errorCode: error.code,
          message: 'The provider may have performed this action. Verify the provider before choosing a final decision.',
          reconciliationStatus: finalEvent ? finalEvent.decision : history.length ? 'still_unknown' : 'unreconciled',
          history,
        }
      }),
    })
  },

  async POST(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const execution = await verifyOrgAccess(TABLES.executions, params.id, ctx.orgId)
    if (!execution) return notFound('Execution not found')
    if (execution.status !== 'failed') return badRequest('Only failed executions with ambiguous provider outcomes can be reconciled')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Expected a JSON object')
    const data = body as Record<string, unknown>
    const nodeExecutionId = typeof data.nodeExecutionId === 'string' ? data.nodeExecutionId.trim() : ''
    const decision = typeof data.decision === 'string' ? data.decision : ''
    const providerReference = typeof data.providerReference === 'string' ? data.providerReference.trim() : null
    if (!nodeExecutionId || nodeExecutionId.length > 100) return badRequest('nodeExecutionId is required')
    if (!['confirmed_succeeded', 'confirmed_not_performed', 'still_unknown'].includes(decision)) return badRequest('decision must be confirmed_succeeded, confirmed_not_performed, or still_unknown')
    if (providerReference && (providerReference.length > 200 || /[\r\n]/.test(providerReference))) return badRequest('providerReference must be at most 200 characters and contain no line breaks')
    if (FINAL_DECISIONS.has(decision) && !providerReference) return badRequest('A provider reference is required for a final reconciliation decision')

    const { data: node, error: nodeLookupError } = await supabaseAdmin
      .from(TABLES.node_executions)
      .select('id, status, error')
      .eq('id', nodeExecutionId)
      .eq('execution_id', params.id)
      .maybeSingle()
    if (nodeLookupError) return serverError('Failed to verify the ambiguous node execution')
    if (!node) return notFound('Ambiguous provider action not found')
    const decodedError = decodeSensitiveField('node_executions', 'error', node.error)
    const errorCode = decodedError && typeof decodedError === 'object' && !Array.isArray(decodedError)
      ? String((decodedError as Record<string, unknown>).code || '')
      : ''
    if (!['error', 'timeout'].includes(String(node.status)) || !AMBIGUOUS_CODES.has(errorCode)) {
      return badRequest('This node does not have an ambiguous provider outcome')
    }

    const { data: result, error } = await supabaseAdmin.rpc('record_provider_action_reconciliation', {
      p_execution_id: params.id,
      p_node_execution_id: nodeExecutionId,
      p_org_id: ctx.orgId,
      p_actor_id: ctx.userId,
      p_decision: decision,
      p_provider_reference: providerReference,
      p_error_code: errorCode,
    })
    if (error) {
      logger.error({ error, executionId: params.id, nodeExecutionId, orgId: ctx.orgId }, 'Provider action reconciliation failed')
      return serverError('Failed to record provider action reconciliation')
    }
    if (!result || typeof result !== 'object') return serverError('Provider reconciliation returned an invalid result')
    const outcome = result as Record<string, unknown>
    if (typeof outcome.error === 'string') {
      switch (outcome.error) {
        case 'execution_not_found':
        case 'node_execution_not_found': return notFound('Ambiguous provider action not found')
        case 'execution_not_failed': return badRequest('Execution is no longer failed')
        case 'node_outcome_not_ambiguous': return badRequest('This node does not have an ambiguous provider outcome')
        case 'already_reconciled': return badRequest('A final reconciliation decision has already been recorded')
        case 'provider_reference_too_long': return badRequest('Provider reference is too long')
        case 'multiple_external_writes': return badRequest('This node produced multiple independent external writes. They must be reconciled individually; no checkpoint was changed.')
        case 'ledger_already_done': return badRequest('The external-write ledger already records this action as complete, so it cannot be marked as not performed.')
        default: return badRequest('Provider action could not be reconciled')
      }
    }
    return ok({
      ...outcome,
      message: decision === 'still_unknown'
        ? 'The outcome remains unknown. Do not retry the workflow.'
        : 'Decision recorded for audit. This does not resume or replay the workflow; review downstream state before starting any new execution.',
    })
  },
})

export const { GET, POST } = handlers
