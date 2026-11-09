import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { reconcilePendingAiBudgetSettlements } from '@/services/ai-budget'

const orgId = process.env.E2E_TEST_ORG_ID
const executionId = process.env.E2E_TEST_EXECUTION_ID
if (!orgId || !executionId || !executionId.startsWith('exec-')) {
  throw new Error('E2E_TEST_ORG_ID and a persisted exec-* E2E_TEST_EXECUTION_ID are required')
}

const { data: execution, error: executionError } = await supabaseAdmin
  .from(TABLES.executions)
  .select('id,project_id')
  .eq('id', executionId)
  .maybeSingle()
if (executionError || !execution?.id) {
  throw new Error('Could not resolve the disposable execution used by the AI reconciliation test')
}

const suffix = crypto.randomUUID()
const successfulNodeId = `ne-${suffix}`
const unknownNodeId = `ne-${crypto.randomUUID()}`
const successfulRunId = `${executionId}:${successfulNodeId}`
const unknownRunId = `${executionId}:${unknownNodeId}`
const createdAt = new Date(Date.now() - 2 * 60_000).toISOString()
const insertedNodeIds: string[] = []
const insertedRunIds: string[] = []

try {
  const { error: successNodeError } = await supabaseAdmin.from(TABLES.node_executions).insert({
    id: successfulNodeId,
    execution_id: executionId,
    node_id: `phase1-reconcile-success-${suffix}`,
    node_type: 'ai_agent',
    status: 'success',
    input: {},
    output: {
      provider: 'local',
      model: 'phase1-instrumented-model',
      usage: {
        prompt_tokens: 7,
        completion_tokens: 3,
        total_tokens: 10,
        usageReported: true,
        providerRequestIds: [`phase1-reconcile-request-${suffix}`],
      },
    },
    started_at: createdAt,
    finished_at: new Date().toISOString(),
  })
  if (successNodeError) throw successNodeError
  insertedNodeIds.push(successfulNodeId)

  const { error: successReservationError } = await supabaseAdmin.from('ai_budget_reservations').insert({
    run_id: successfulRunId,
    org_id: orgId,
    reserved_tokens: 500,
    status: 'reserved',
    operation: 'workflow_node:ai_agent',
    provider: 'local',
    model: 'phase1-instrumented-model',
    created_at: createdAt,
  })
  if (successReservationError) throw successReservationError
  insertedRunIds.push(successfulRunId)

  // A direct AI API operation has no workflow node checkpoint. Its shared
  // finalizer must have persisted a sanitized usage snapshot before failing.
  const directRunId = `phase1-direct-ai-reconcile-${suffix}`
  const directRequestId = `phase1-direct-ai-request-${suffix}`
  const { error: directReservationError } = await supabaseAdmin.from('ai_budget_reservations').insert({
    run_id: directRunId,
    org_id: orgId,
    reserved_tokens: 300,
    status: 'reserved',
    operation: 'ai_operation',
    provider: 'local',
    model: 'phase1-instrumented-model',
    created_at: createdAt,
  })
  if (directReservationError) throw directReservationError
  insertedRunIds.push(directRunId)
  const { data: pendingSnapshotSaved, error: pendingSnapshotError } = await supabaseAdmin.rpc('record_ai_run_pending_settlement', {
    p_org_id: orgId,
    p_run_id: directRunId,
    p_status: 'completed',
    p_actual_tokens: 12,
    p_usage: {
      inputTokens: 8,
      outputTokens: 4,
      embeddingTokens: null,
      cacheReadInputTokens: null,
      cacheWrite5mInputTokens: null,
      cacheWrite1hInputTokens: null,
      cacheWrite30mInputTokens: null,
      cacheWrite12hInputTokens: null,
      embeddingModel: null,
      usageReported: true,
      providerRequestIds: [directRequestId],
      pricingRegion: null,
      pricingTier: null,
      pricingRateType: null,
      allowServerPricingScopeFallback: true,
    },
  })
  if (pendingSnapshotError || pendingSnapshotSaved !== true) {
    throw new Error('Could not persist the simulated direct AI pending-settlement snapshot')
  }
  // The production worker intentionally waits for a grace period before
  // retrying fresh snapshots. Age this disposable test row, not the policy.
  const { error: ageSnapshotError } = await supabaseAdmin.from('ai_budget_reservations')
    .update({ pending_settlement_at: createdAt })
    .eq('org_id', orgId)
    .eq('run_id', directRunId)
  if (ageSnapshotError) throw ageSnapshotError

  // Missing provider usage must retain the complete reservation even if a
  // caller supplies a zero or partial token total.
  const directUnknownRunId = `phase1-direct-ai-unreported-${suffix}`
  const { error: directUnknownReservationError } = await supabaseAdmin.from('ai_budget_reservations').insert({
    run_id: directUnknownRunId,
    org_id: orgId,
    reserved_tokens: 250,
    status: 'reserved',
    operation: 'ai_operation',
    provider: 'local',
    model: 'phase1-instrumented-model',
    created_at: createdAt,
  })
  if (directUnknownReservationError) throw directUnknownReservationError
  insertedRunIds.push(directUnknownRunId)
  const { data: directUnknownSnapshotSaved, error: directUnknownSnapshotError } = await supabaseAdmin.rpc('record_ai_run_pending_settlement', {
    p_org_id: orgId,
    p_run_id: directUnknownRunId,
    p_status: 'completed',
    p_actual_tokens: 1,
    p_usage: {
      // These counters are present but explicitly unreported. They must
      // not become partial billed usage or lower the retained reservation.
      inputTokens: 8,
      outputTokens: 4,
      embeddingTokens: 2,
      cacheReadInputTokens: null,
      cacheWrite5mInputTokens: null,
      cacheWrite1hInputTokens: null,
      cacheWrite30mInputTokens: null,
      cacheWrite12hInputTokens: null,
      embeddingModel: null,
      usageReported: false,
      providerRequestIds: [],
      pricingRegion: null,
      pricingTier: null,
      pricingRateType: null,
      allowServerPricingScopeFallback: true,
    },
  })
  if (directUnknownSnapshotError || directUnknownSnapshotSaved !== true) {
    throw new Error('Could not persist the direct AI missing-usage settlement snapshot')
  }
  const { error: ageUnknownSnapshotError } = await supabaseAdmin.from('ai_budget_reservations')
    .update({ pending_settlement_at: createdAt })
    .eq('org_id', orgId)
    .eq('run_id', directUnknownRunId)
  if (ageUnknownSnapshotError) throw ageUnknownSnapshotError

  const summary = await reconcilePendingAiBudgetSettlements({ orgId, graceMs: 30_000, limit: 100 })
  const { data: settled, error: settledReadError } = await supabaseAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,input_tokens,output_tokens,provider_request_ids,cost_status')
    .eq('org_id', orgId).eq('run_id', successfulRunId).maybeSingle()
  if (settledReadError || !settled || settled.status !== 'completed'
    || Number(settled.actual_tokens) !== 10
    || Number(settled.input_tokens) !== 7
    || Number(settled.output_tokens) !== 3
    || !Array.isArray(settled.provider_request_ids)
    || !settled.provider_request_ids.includes(`phase1-reconcile-request-${suffix}`)) {
    throw new Error(`Durable successful AI node checkpoint was not reconciled: ${JSON.stringify({ summary, settled, settledReadError })}`)
  }
  const { data: directSettled, error: directSettledError } = await supabaseAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,input_tokens,output_tokens,provider_request_ids')
    .eq('org_id', orgId).eq('run_id', directRunId).maybeSingle()
  if (directSettledError || !directSettled || directSettled.status !== 'completed'
    || Number(directSettled.actual_tokens) !== 12
    || Number(directSettled.input_tokens) !== 8
    || Number(directSettled.output_tokens) !== 4
    || !Array.isArray(directSettled.provider_request_ids)
    || !directSettled.provider_request_ids.includes(directRequestId)) {
    throw new Error('Direct AI reservation was not reconciled from its sanitized pending-settlement snapshot')
  }
  const { data: directUnknownSettled, error: directUnknownSettledError } = await supabaseAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens,input_tokens,output_tokens,embedding_tokens,cache_read_input_tokens,cost_status,estimated_cost_microusd')
    .eq('org_id', orgId).eq('run_id', directUnknownRunId).maybeSingle()
  if (directUnknownSettledError || !directUnknownSettled
    || directUnknownSettled.status !== 'completed'
    || Number(directUnknownSettled.actual_tokens) !== 250
    || Number(directUnknownSettled.reserved_tokens) !== 250
    || directUnknownSettled.input_tokens !== null
    || directUnknownSettled.output_tokens !== null
    || directUnknownSettled.embedding_tokens !== null
    || directUnknownSettled.cache_read_input_tokens !== null
    || directUnknownSettled.cost_status !== 'usage_incomplete'
    || directUnknownSettled.estimated_cost_microusd !== null) {
    throw new Error('Direct AI missing usage incorrectly released the reservation or received a fabricated cost')
  }

  const { error: unknownNodeError } = await supabaseAdmin.from(TABLES.node_executions).insert({
    id: unknownNodeId,
    execution_id: executionId,
    node_id: `phase1-reconcile-unknown-${suffix}`,
    node_type: 'ai_agent',
    status: 'error',
    input: {},
    output: {},
    error: { code: 'EXECUTION_OUTCOME_UNKNOWN', outcome: 'unknown' },
    started_at: createdAt,
    finished_at: new Date().toISOString(),
  })
  if (unknownNodeError) throw unknownNodeError
  insertedNodeIds.push(unknownNodeId)

  const { error: unknownReservationError } = await supabaseAdmin.from('ai_budget_reservations').insert({
    run_id: unknownRunId,
    org_id: orgId,
    reserved_tokens: 400,
    status: 'reserved',
    operation: 'workflow_node:ai_agent',
    provider: 'local',
    model: 'phase1-instrumented-model',
    created_at: createdAt,
  })
  if (unknownReservationError) throw unknownReservationError
  insertedRunIds.push(unknownRunId)

  await reconcilePendingAiBudgetSettlements({ orgId, graceMs: 30_000, limit: 100 })
  const { data: unknown, error: unknownReadError } = await supabaseAdmin.from('ai_budget_reservations')
    .select('status,actual_tokens,reserved_tokens')
    .eq('org_id', orgId).eq('run_id', unknownRunId).maybeSingle()
  if (unknownReadError || unknown?.status !== 'reserved' || unknown.actual_tokens !== null
    || Number(unknown.reserved_tokens) !== 400) {
    throw new Error('Ambiguous failed/unknown provider outcome was incorrectly settled or released')
  }

  console.log('Workflow AI budget reconciliation runtime checks passed: durable success settled; ambiguous outcome retained.')
} finally {
  if (insertedRunIds.length) {
    const { error } = await supabaseAdmin.from('ai_budget_reservations').delete()
      .eq('org_id', orgId).in('run_id', insertedRunIds)
    if (error) console.error('Could not clean AI reconciliation budget fixtures:', error.message)
  }
  if (insertedNodeIds.length) {
    const { error } = await supabaseAdmin.from(TABLES.node_executions).delete().in('id', insertedNodeIds)
    if (error) console.error('Could not clean AI reconciliation checkpoint fixtures:', error.message)
  }
}
