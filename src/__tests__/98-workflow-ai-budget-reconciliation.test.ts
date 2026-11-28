import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { finalizeAiRunBudget, reconcilePendingAiBudgetSettlements } from '@/services/ai-budget'

type Row = Record<string, any>
const tables: Record<string, Row[]> = {}
let failFinalization = false
let failPricingProfile = false
let failAttributionRead = false
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }

function matches(row: Row, filters: Array<(candidate: Row) => boolean>) {
  return filters.every(filter => filter(row))
}

const fakeFrom = (table: string) => {
  const filters: Array<(row: Row) => boolean> = []
  let operation: 'select' | 'update' = 'select'
  let payload: Row = {}
  let sortField: string | null = null
  let sortAscending = true
  let maxRows: number | null = null
  const selectedFields = new Set<string>()

  const run = async (single = false) => {
    if (failAttributionRead && table === 'ai_budget_reservations' && operation === 'select' && selectedFields.has('run_id')) {
      failAttributionRead = false
      return { data: null, error: { message: 'temporary attribution read outage' } }
    }
    let rows = (tables[table] || []).filter(row => matches(row, filters))
    if (sortField) rows = [...rows].sort((a, b) => {
      const result = String(a[sortField!] ?? '').localeCompare(String(b[sortField!] ?? ''))
      return sortAscending ? result : -result
    })
    if (maxRows !== null) rows = rows.slice(0, maxRows)
    if (operation === 'update') {
      for (const row of rows) Object.assign(row, payload)
    }
    return { data: single ? (rows[0] ?? null) : rows, error: null }
  }

  const builder: any = {
    select() { return builder },
    eq(field: string, value: unknown) { selectedFields.add(field); filters.push(row => row[field] === value); return builder },
    is(field: string, value: unknown) {
      filters.push(row => value === null ? row[field] == null : row[field] === value)
      return builder
    },
    not(field: string, operator: string, value: unknown) {
      if (operator === 'is' && value === null) filters.push(row => row[field] != null)
      return builder
    },
    like(field: string, pattern: string) {
      const prefix = pattern.endsWith('%') ? pattern.slice(0, -1) : pattern
      filters.push(row => String(row[field] ?? '').startsWith(prefix))
      return builder
    },
    lt(field: string, value: string) { filters.push(row => String(row[field] ?? '') < value); return builder },
    order(field: string, options?: { ascending?: boolean }) {
      sortField = field
      sortAscending = options?.ascending !== false
      return builder
    },
    limit(value: number) { maxRows = value; return builder },
    update(value: Row) { operation = 'update'; payload = value; return builder },
    maybeSingle() { return run(true) },
    then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
      return run().then(resolve, reject)
    },
  }
  return builder
}

const fakeRpc = async (name: string, args: Row) => {
  if (name === 'record_ai_run_pending_settlement') {
    const row = (tables.ai_budget_reservations || []).find(candidate =>
      candidate.org_id === args.p_org_id && candidate.run_id === args.p_run_id)
    if (!row) return { data: false, error: null }
    if (row.status !== 'reserved') {
      return { data: row.pending_status === args.p_status
        && row.pending_actual_tokens === args.p_actual_tokens
        && JSON.stringify(row.pending_usage) === JSON.stringify(args.p_usage), error: null }
    }
    if (row.pending_status && (row.pending_status !== args.p_status
      || row.pending_actual_tokens !== args.p_actual_tokens
      || JSON.stringify(row.pending_usage) !== JSON.stringify(args.p_usage))) return { data: false, error: null }
    Object.assign(row, { pending_status: args.p_status, pending_actual_tokens: args.p_actual_tokens, pending_usage: args.p_usage, pending_settlement_at: new Date().toISOString() })
    return { data: true, error: null }
  }
  if (name === 'get_ai_pricing_profile') return failPricingProfile ? { data: null, error: { message: 'pricing profile service unavailable' } } : { data: [], error: null }
  if (name === 'finalize_ai_run_cost_v3') {
    if (failFinalization) return { data: null, error: { message: 'temporary ledger outage' } }
    const row = (tables.ai_budget_reservations || []).find(candidate =>
      candidate.org_id === args.p_org_id && candidate.run_id === args.p_run_id && candidate.status === 'reserved')
    if (!row) return { data: false, error: null }
    Object.assign(row, {
      status: args.p_status,
      actual_tokens: args.p_status === 'completed' ? args.p_actual_tokens : null,
      input_tokens: args.p_status === 'completed' ? args.p_input_tokens : null,
      output_tokens: args.p_status === 'completed' ? args.p_output_tokens : null,
      embedding_tokens: args.p_status === 'completed' ? args.p_embedding_tokens : null,
      cache_read_input_tokens: args.p_status === 'completed' ? args.p_cache_read_input_tokens : null,
      cache_write_5m_input_tokens: args.p_status === 'completed' ? args.p_cache_write_5m_input_tokens : null,
      cache_write_1h_input_tokens: args.p_status === 'completed' ? args.p_cache_write_1h_input_tokens : null,
      cache_write_30m_input_tokens: args.p_status === 'completed' ? args.p_cache_write_30m_input_tokens : null,
      cache_write_12h_input_tokens: args.p_status === 'completed' ? args.p_cache_write_12h_input_tokens : null,
      estimated_cost_microusd: args.p_estimated_cost_microusd,
      cost_status: args.p_cost_status,
      pricing_catalog_version: args.p_pricing_catalog_version,
      finalized_at: new Date().toISOString(),
    })
    return { data: true, error: null }
  }
  return { data: null, error: { message: 'unexpected RPC ' + name } }
}

const EPOCH = new Date(0).toISOString()

function reservation(runId: string, overrides: Row = {}): Row {
  return {
    run_id: runId,
    org_id: 'org-reconcile',
    reserved_tokens: 500,
    status: 'reserved',
    operation: 'workflow_node:ai_agent',
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    provider: 'openai',
    model: 'gpt-4o-mini',
    // Column is NOT NULL and defaults to the epoch (migration 0076); a scan claims a row by compare-and-set on it.
    reconciliation_checked_at: EPOCH,
    ...overrides,
  }
}

function pendingUsage(overrides: Row = {}): Row {
  return {
    inputTokens: null,
    outputTokens: null,
    embeddingTokens: null,
    cacheReadInputTokens: null,
    cacheWrite5mInputTokens: null,
    cacheWrite1hInputTokens: null,
    cacheWrite30mInputTokens: null,
    cacheWrite12hInputTokens: null,
    embeddingModel: null,
    usageReported: null,
    providerRequestIds: [],
    pricingRegion: null,
    pricingTier: null,
    pricingRateType: null,
    allowServerPricingScopeFallback: true,
    ...overrides,
  }
}

function checkpoint(executionId: string, nodeExecutionId: string, status: string, output: Row = {}): Row {
  return { id: nodeExecutionId, execution_id: executionId, status, output }
}

beforeAll(() => {
  ;(supabaseAdmin as any).from = fakeFrom
  ;(supabaseAdmin as any).rpc = fakeRpc
})

afterAll(() => {
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
})

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { ai_budget_reservations: [], node_executions: [] })
  failFinalization = false
  failPricingProfile = false
  failAttributionRead = false
})

describe('pending workflow AI budget reconciliation', () => {
  test('persists direct AI usage before a transient reservation-attribution read failure', async () => {
    const row = reservation('direct-attribution-recovery', { operation: 'ai_operation' })
    tables.ai_budget_reservations.push(row)
    failAttributionRead = true

    await expect(finalizeAiRunBudget('org-reconcile', 'direct-attribution-recovery', 15, 'completed', {
      inputTokens: 10,
      outputTokens: 5,
      usageReported: true,
      providerRequestIds: ['req-attribution-recovery'],
    })).rejects.toThrow('AI usage cost attribution is temporarily unavailable')

    expect(row.status).toBe('reserved')
    expect(row.pending_status).toBe('completed')
    expect(row.pending_actual_tokens).toBe(15)
    expect(row.pending_usage).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      usageReported: true,
      providerRequestIds: ['req-attribution-recovery'],
    })

    row.pending_settlement_at = new Date(Date.now() - 5 * 60_000).toISOString()
    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, failed: 0 })
    expect(row).toMatchObject({
      status: 'completed',
      actual_tokens: 15,
      input_tokens: 10,
      output_tokens: 5,
      provider_request_ids: ['req-attribution-recovery'],
    })
  })

  test('recovers direct-route settlement after pricing lookup fails following durable snapshot persistence', async () => {
    const row = reservation('direct-pricing-recovery', { operation: 'ai_operation' })
    tables.ai_budget_reservations.push(row)
    failPricingProfile = true

    await expect(finalizeAiRunBudget('org-reconcile', 'direct-pricing-recovery', 15, 'completed', {
      inputTokens: 10,
      outputTokens: 5,
      usageReported: true,
      providerRequestIds: ['req-pricing-recovery'],
    })).rejects.toThrow('Organization AI pricing is unavailable')

    expect(row.status).toBe('reserved')
    expect(row.pending_status).toBe('completed')
    expect(row.pending_actual_tokens).toBe(15)
    expect(row.pending_usage).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      usageReported: true,
      providerRequestIds: ['req-pricing-recovery'],
    })
    expect(JSON.stringify(row.pending_usage)).not.toContain('prompt')
    expect(JSON.stringify(row.pending_usage)).not.toContain('provider response')

    // The worker retry occurs after the safety grace period, and pricing
    // lookup becomes available again. No provider call is involved.
    row.pending_settlement_at = new Date(Date.now() - 5 * 60_000).toISOString()
    failPricingProfile = false
    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, failed: 0 })
    expect(row).toMatchObject({
      status: 'completed',
      actual_tokens: 15,
      input_tokens: 10,
      output_tokens: 5,
      provider_request_ids: ['req-pricing-recovery'],
    })
  })

  test('reconciles direct AI reservations from a sanitized pending settlement without a workflow checkpoint', async () => {
    tables.ai_budget_reservations.push(reservation('direct-agent-run', {
      operation: 'ai_operation',
      pending_status: 'completed',
      pending_actual_tokens: 12,
      pending_usage: pendingUsage({
        inputTokens: 8,
        outputTokens: 4,
        usageReported: true,
        providerRequestIds: ['req-direct'],
      }),
      pending_settlement_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, awaitingCheckpoint: 0, failed: 0 })
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'completed',
      actual_tokens: 12,
      input_tokens: 8,
      output_tokens: 4,
      provider_request_ids: ['req-direct'],
    })
  })

  test('keeps provider-error reservations charged after failed settlement recovery', async () => {
    tables.ai_budget_reservations.push(reservation('direct-agent-error', {
      operation: 'ai_operation',
      pending_status: 'failed',
      pending_actual_tokens: 500,
      pending_usage: pendingUsage({ usageReported: false }),
      pending_settlement_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, failed: 0 })
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'failed',
      actual_tokens: null,
      reserved_tokens: 500,
    })
  })

  test('settles usage and request IDs from a durable successful node checkpoint', async () => {
    tables.ai_budget_reservations.push(reservation('exec-success:ne-success'))
    tables.node_executions.push(checkpoint('exec-success', 'ne-success', 'success', {
      provider: 'openai',
      model: 'gpt-4o-mini',
      // Real node output marks provider-confirmed usage explicitly; without it the reservation stays fully charged.
      usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20, usageReported: true, providerRequestIds: ['req-success'] },
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, awaitingCheckpoint: 0, failed: 0 })
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'completed',
      actual_tokens: 20,
      input_tokens: 12,
      output_tokens: 8,
      provider_request_ids: ['req-success'],
    })
  })

  test('retains running, error, missing and malformed checkpoints without releasing budget', async () => {
    tables.ai_budget_reservations.push(
      reservation('exec-running:ne-running'),
      reservation('exec-error:ne-error'),
      reservation('exec-missing:ne-missing'),
      reservation('not-a-workflow-run'),
    )
    tables.node_executions.push(
      checkpoint('exec-running', 'ne-running', 'running'),
      checkpoint('exec-error', 'ne-error', 'error', { usage: { total_tokens: 0 } }),
    )

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 4, reconciled: 0, awaitingCheckpoint: 3, invalidIdentity: 1 })
    expect(tables.ai_budget_reservations.every(row => row.status === 'reserved')).toBe(true)
  })

  test('does not settle a success checkpoint with absent provider usage below the reservation', async () => {
    tables.ai_budget_reservations.push(reservation('exec-no-usage:ne-no-usage'))
    tables.node_executions.push(checkpoint('exec-no-usage', 'ne-no-usage', 'success', { provider: 'openai', model: 'gpt-4o-mini' }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result.reconciled).toBe(1)
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'completed',
      actual_tokens: 500,
      cost_status: 'usage_incomplete',
      estimated_cost_microusd: null,
    })
  })

  test('retains the full reservation when a successful checkpoint contains conflicting provider token aliases', async () => {
    tables.ai_budget_reservations.push(reservation('exec-conflicting-usage:ne-conflicting-usage'))
    tables.node_executions.push(checkpoint('exec-conflicting-usage', 'ne-conflicting-usage', 'success', {
      provider: 'openai',
      model: 'gpt-4o-mini',
      usage: {
        prompt_tokens: 12,
        promptTokens: 13,
        completion_tokens: 8,
        total_tokens: 20,
        usageReported: true,
      },
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, failed: 0 })
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'completed',
      actual_tokens: 500,
      input_tokens: null,
      output_tokens: null,
      cost_status: 'usage_incomplete',
      estimated_cost_microusd: null,
    })
  })

  test('retains the full reservation when checkpoint total tokens contradict input plus output', async () => {
    tables.ai_budget_reservations.push(reservation('exec-understated-total:ne-understated-total'))
    tables.node_executions.push(checkpoint('exec-understated-total', 'ne-understated-total', 'success', {
      provider: 'openai',
      model: 'gpt-4o-mini',
      usage: {
        prompt_tokens: 120,
        completion_tokens: 80,
        total_tokens: 5,
        usageReported: true,
      },
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, failed: 0 })
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'completed',
      actual_tokens: 500,
      input_tokens: null,
      output_tokens: null,
      cost_status: 'usage_incomplete',
      estimated_cost_microusd: null,
    })
  })

  test('does not price partial counters when the provider marks usage as unreported', async () => {
    tables.ai_budget_reservations.push(reservation('direct-partial-unreported', { operation: 'ai_operation' }))
    tables.ai_budget_reservations[0].pending_status = 'completed'
    tables.ai_budget_reservations[0].pending_actual_tokens = 500
    tables.ai_budget_reservations[0].pending_usage = pendingUsage({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadInputTokens: 2,
      usageReported: false,
    })
    tables.ai_budget_reservations[0].pending_settlement_at = new Date(Date.now() - 5 * 60_000).toISOString()

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 1, failed: 0 })
    expect(tables.ai_budget_reservations[0]).toMatchObject({
      status: 'completed',
      actual_tokens: 500,
      input_tokens: null,
      output_tokens: null,
      embedding_tokens: null,
      cache_read_input_tokens: null,
      cost_status: 'usage_incomplete',
      estimated_cost_microusd: null,
    })
  })

  test('normalizes a missing usage completeness flag to unavailable and avoids partial pricing', async () => {
    const row = reservation('direct-usage-flag-missing', { operation: 'ai_operation' })
    tables.ai_budget_reservations.push(row)

    await finalizeAiRunBudget('org-reconcile', 'direct-usage-flag-missing', 15, 'completed', {
      inputTokens: 10,
      outputTokens: 5,
    })

    expect(row.pending_usage).toMatchObject({ usageReported: false })
    expect(row).toMatchObject({
      status: 'completed',
      actual_tokens: 500,
      input_tokens: null,
      output_tokens: null,
      embedding_tokens: null,
      cost_status: 'usage_incomplete',
      estimated_cost_microusd: null,
    })
  })

  test('advances through legacy reservation batches instead of starving rows after the first batch', async () => {
    for (let index = 0; index < 101; index += 1) {
      tables.ai_budget_reservations.push(reservation(
        `exec-fair-${String(index).padStart(3, '0')}:ne-fair-${String(index).padStart(3, '0')}`,
        { created_at: new Date(Date.now() - 10 * 60_000).toISOString() },
      ))
    }

    const first = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000, limit: 100 })
    expect(first).toMatchObject({ scanned: 100, awaitingCheckpoint: 100 })
    const uncheckedAfterFirstPass = tables.ai_budget_reservations.filter(row => row.reconciliation_checked_at === EPOCH)
    expect(uncheckedAfterFirstPass).toHaveLength(1)

    const second = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000, limit: 100 })
    expect(second).toMatchObject({ scanned: 1, awaitingCheckpoint: 1 })
    expect(tables.ai_budget_reservations.every(row => row.reconciliation_checked_at !== EPOCH)).toBe(true)
    expect(tables.ai_budget_reservations.every(row => row.status === 'reserved')).toBe(true)
  })

  test('keeps reservation intact when ledger finalization is still unavailable', async () => {
    failFinalization = true
    tables.ai_budget_reservations.push(reservation('exec-retry:ne-retry'))
    tables.node_executions.push(checkpoint('exec-retry', 'ne-retry', 'success', {
      provider: 'openai',
      model: 'gpt-4o-mini',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 30_000 })
    expect(result).toMatchObject({ scanned: 1, reconciled: 0, failed: 1 })
    expect(tables.ai_budget_reservations[0].status).toBe('reserved')
  })

  test('ignores reservations still inside the reconciliation grace period', async () => {
    tables.ai_budget_reservations.push(reservation('exec-recent:ne-recent', {
      created_at: new Date().toISOString(),
    }))
    tables.node_executions.push(checkpoint('exec-recent', 'ne-recent', 'success', {
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }))

    const result = await reconcilePendingAiBudgetSettlements({ graceMs: 60_000 })
    expect(result.scanned).toBe(0)
    expect(tables.ai_budget_reservations[0].status).toBe('reserved')
  })
})
