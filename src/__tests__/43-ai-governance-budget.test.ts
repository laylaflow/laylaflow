import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { reportedWorkflowAiUsageTokens } from '@/services/ai-budget'

const root = process.cwd()

describe('AI governance token budget', () => {
  test('workflow usage totals require safe integer provider counters and preserve reservations otherwise', () => {
    expect(reportedWorkflowAiUsageTokens({ usage: { total_tokens: Number.MAX_SAFE_INTEGER + 1 } }, 900)).toBe(900)
    expect(reportedWorkflowAiUsageTokens({ usage: { prompt_tokens: 10.5, completion_tokens: 2 } }, 900)).toBe(900)
    expect(reportedWorkflowAiUsageTokens({ usage: { prompt_tokens: 10, completion_tokens: 2, embeddingTokens: 3 } }, 900)).toBe(15)
    expect(reportedWorkflowAiUsageTokens({ usage: { total_tokens: 2_147_483_647, embeddingTokens: 10 } }, 900)).toBe(2_147_483_647)
  })

  test('migration serializes reservations per organization and restricts direct browser access', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0039_ai_usage_budgets.sql'), 'utf8')
    expect(migration).toContain('create table if not exists public.org_ai_budgets')
    expect(migration).toContain('create table if not exists public.ai_budget_reservations')
    expect(migration).toContain('for update')
    expect(migration).toContain('v_used + p_requested_tokens > v_limit')
    expect(migration).toContain('revoke all on public.ai_budget_reservations from anon, authenticated')
    expect(migration).toContain('create or replace function public.get_ai_budget_usage')
  })

  test('agent run reserves the worst-case token budget before invoking the model', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
    expect(route.indexOf('reserveAiRunBudget(')).toBeGreaterThan(-1)
    expect(route.indexOf('reserveAiRunBudget(')).toBeLessThan(route.indexOf('attempt: (candidate) => createAgentRun('))
    // The router itself must reserve before every provider attempt (behaviour is covered in 83-ai-model-routing).
    const router = fs.readFileSync(path.join(root, 'src/services/ai-routing.ts'), 'utf8')
    expect(router.indexOf('await params.reserve(candidate, index)')).toBeLessThan(router.indexOf('await params.attempt(candidate, index)'))
    expect(route).toContain('maxIterationsValue * (estimatedInputTokens + maxTokensValue)')
    expect(route).toContain("'AI_DAILY_BUDGET_EXCEEDED'")
    expect(route).toContain('return budget.allowed')
    expect(route).toContain('forbidden(budgetMessage(lastBudget))')
  })

  test('all server-side AI completion routes reserve budget before provider calls', () => {
    const routes = [
      ['src/app/api/v1/ai/rag/query/route.ts', 'runRAGPipeline('],
      ['src/app/api/v1/ai/workflows/generate/route.ts', 'completeText('],
      ['src/app/api/v1/ai/workflows/explain/route.ts', 'completeText('],
      ['src/services/execution-diagnosis.ts', 'completeText('],
    ] as const
    for (const [relativePath, providerCall] of routes) {
      const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
      expect(source).toContain('reserveAiRunBudget(')
      expect(source).toContain('finalizeAiRunBudget(')
      expect(source.indexOf('reserveAiRunBudget(')).toBeLessThan(source.indexOf(providerCall))
      expect(source).toContain("'failed'")
    }
  })

  test('ambiguous provider failures retain conservative reservations across completion routes', () => {
    const routes = [
      'src/app/api/v1/ai/rag/query/route.ts',
      'src/app/api/v1/ai/workflows/generate/route.ts',
      'src/app/api/v1/ai/workflows/explain/route.ts',
      'src/services/execution-diagnosis.ts',
    ]
    for (const relativePath of routes) {
      const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
      expect(source).toContain("finalizeAiRunBudget(ctx.orgId, budgetRunId, reservedBudgetTokens, 'failed')")
      expect(source).not.toContain("finalizeAiRunBudget(ctx.orgId, budgetRunId, 0, 'failed')")
    }
  })

  test('knowledge-base ingestion enforces a streaming request byte limit before JSON parsing', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/knowledge-base/route.ts'), 'utf8')
    expect(route).toContain("import { readBoundedRequestJson } from '@/services/http-utils'")
    // 3 MB: room for a 2 MB Word or Excel file as base64. Text content is still capped at 200k characters by the schema.
    expect(route).toContain('readBoundedRequestJson(req, 3_000_000)')
    expect(route).not.toContain('body = await req.json()')
    expect(route).toContain('Invalid or oversized JSON body')
  })

  test('budget reservation identifiers support non-agent AI routes', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0039_ai_usage_budgets.sql'), 'utf8')
    expect(migration).toContain('run_id text primary key,')
    expect(migration).not.toContain('run_id text primary key references public.agent_runs')
  })

  test('governance settings are admin-only and enforce bounded limits', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/route.ts'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain('1_000_000_000')
    expect(route).toContain("rpc('get_ai_budget_usage'")
    const ui = fs.readFileSync(path.join(root, 'src/components/settings/ai-governance-page.tsx'), 'utf8')
    expect(ui).toContain('Save budget')
    expect(ui).toContain('Used or reserved')
  })
})



describe('custom connector AI usage accounting', () => {
  test('uses exact bounded totals and rejects unsafe provider request IDs', () => {
    const executors = fs.readFileSync(path.join(root, 'src/services/node-executors/integrations.ts'), 'utf8')
    expect(executors).toContain('reportedTokenTotal = usageReported')
    expect(executors).toContain('BigInt(inputTokens) + BigInt(outputTokens)')
    expect(executors).toContain('reportedTokenTotal <= BigInt(Number.MAX_SAFE_INTEGER)')
    expect(executors).toContain('!/[\\u0000-\\u001f\\u007f]/.test(id)')
    expect(executors).toContain(': spec.requestedTokens')
  })
})

describe('workflow AI node budget coverage', () => {
  test('execution engine reserves before executing AI nodes and finalizes reported usage', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine.indexOf('reserveAiRunBudget(executionOrgId, aiReservationId, aiReservationTokens, { operation:')).toBeLessThan(engine.indexOf('await executeNodeWithSafeRetries(resolvedNode'))
    expect(engine).toContain("code: 'AI_DAILY_BUDGET_EXCEEDED'")
    expect(engine).toContain("code: 'AI_BUDGET_UNAVAILABLE'")
    expect(engine).toContain('reportedWorkflowAiUsageTokens(result.output, aiReservationTokens)')
    expect(engine).toContain('await finalizeAiRunBudget(executionOrgId, aiReservationId, chargedTokens, budgetStatus, extractAiUsageDetails(result.output))')
  })

  test('AI ledger finalization failure cannot discard a completed provider result before checkpointing', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const finalization = engine.indexOf('Workflow AI usage finalization failed; preserving node outcome')
    // After commit c8d2b53 ('execute deterministic pure DAG fan-out waves'),
    // there are TWO checkpoint_node_success call sites: one in the wave
    // (parallel fan-out) path and one in the sequential per-node path that
    // carries the AI budget finalization. Anchor the checkpoint search to
    // the one AFTER the finalization block — that is the checkpoint this
    // invariant guards (the wave checkpoint belongs to a different code
    // path with no AI budget finalization).
    const checkpoint = engine.indexOf("rpc('checkpoint_node_success'", finalization)
    expect(finalization).toBeGreaterThan(-1)
    expect(checkpoint).toBeGreaterThan(finalization)
    expect(engine.slice(engine.indexOf('if (aiBudgetReserved)'), checkpoint)).toContain('catch (error)')
    expect(engine.slice(engine.indexOf('if (aiBudgetReserved)'), checkpoint)).toContain('logger.error')
    expect(engine.slice(engine.indexOf('if (aiBudgetReserved)'), checkpoint)).toContain('reserved budget for reconciliation')
  })

  test('all workflow AI node types preserve local provider attribution and RAG usage details', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const executors = fs.readFileSync(path.join(root, 'src/services/node-executors/ai.ts'), 'utf8')
    expect(engine).toContain('localAiTestProvider')
    expect(executors).toContain("provider: localBase ? 'local' : 'openai'")
    expect(executors).toContain('usage: result.totalTokens')
    expect(executors).toContain('providerRequestIds')
    expect(executors).toContain('assertLoopbackHttpUrl(configuredLocalUrl)')
  })

  test('workflow estimator covers agent, completion, and legacy knowledge-base nodes', () => {
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(budget).toContain("['ai_agent', 'openai_completion', 'rag_query', 'format_social']")
    expect(budget).toContain("nodeData.knowledgeBaseId !== undefined ? 'rag_query'")
    expect(budget).toContain('estimate.rounds * (estimate.estimatedInputTokens + maxOutputPerRound)')
    expect(budget).toContain('return reservedTokens')
  })
})


describe('AI governance usage history', () => {
  test('recent usage uses an organization-scoped RPC, a UTC-day boundary, and a server-side limit', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/route.ts'), 'utf8')
    expect(route).toContain("rpc('get_ai_budget_recent_usage'")
    expect(route).toContain('p_org_id: ctx.orgId')
    expect(route).toContain('p_since: utcDayStart.toISOString()')
    expect(route).toContain('recentUsage')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0045_ai_budget_money_text_rpc.sql'), 'utf8')
    expect(migration).toContain('where r.org_id = p_org_id and r.created_at >= p_since')
    expect(migration).toContain('order by r.created_at desc')
    expect(migration).toContain('limit 25')
    expect(migration).toContain('r.estimated_cost_microusd::text')
  })

  test('governance UI renders bounded recent usage and documents workflow node coverage', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/settings/ai-governance-page.tsx'), 'utf8')
    expect(ui).toContain('Recent AI usage')
    expect(ui).toContain('data.recentUsage.map')
    expect(ui).toContain('supported AI workflow nodes')
    // Unpriced or incomplete usage is labelled per row and explained in the budget note; no cost is invented for it.
    expect(ui).toContain('Model not priced')
    expect(ui).toContain('marked usage-incomplete')
  })
})

  
describe('atomic AI budget reservation attribution', () => {
  test('reservation and provider/model metadata are written by one transactional RPC', () => {
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0075_atomic_ai_budget_reservation_attribution.sql'), 'utf8')
    const localRunner = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')
    const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
    expect(budget).toContain("rpc('reserve_ai_run_budget_with_attribution'")
    expect(budget).toContain('p_operation: operation')
    expect(budget).toContain('p_provider: provider')
    expect(budget).toContain('p_model: model')
    expect(migration).toContain('from public.reserve_ai_run_budget(p_org_id, p_run_id, p_requested_tokens)')
    expect(migration).toContain("raise exception 'invalid AI usage attribution'")
    expect(migration).toContain('if not found then')
    expect(migration).toContain('revoke all on function public.reserve_ai_run_budget_with_attribution')
    expect(localRunner).toContain('supabase/tests/0075_ai_budget_atomic_attribution.sql')
    expect(ci).toContain('scripts/test-disposable-db.mjs') // CI delegates to the canonical harness; the file list is asserted against it
    const productionVerifier = fs.readFileSync(path.join(root, 'scripts/verify-production.mjs'), 'utf8')
    expect(productionVerifier).toContain('public.reserve_ai_run_budget_with_attribution')
    expect(productionVerifier).toContain('supabase/tests/0075_ai_budget_atomic_attribution.sql')
    const pendingMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0076_ai_budget_pending_settlement.sql'), 'utf8')
    expect(pendingMigration).toContain('record_ai_run_pending_settlement')
    expect(pendingMigration).toContain('pending_usage')
    expect(productionVerifier).toContain('supabase/tests/0076_ai_budget_pending_settlement.sql')
    const executionTimeoutMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0077_execution_timeout_snapshot.sql'), 'utf8')
    expect(executionTimeoutMigration).toContain('timeout_ms integer not null default 300000')
    expect(productionVerifier).toContain('supabase/tests/0077_execution_timeout_snapshot.sql')
  })
})

describe('workflow AI budget recovery wiring', () => {
  test('worker periodically reconciles only aged reservations with durable successful node checkpoints', () => {
    const service = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const processWorker = fs.readFileSync(path.join(root, 'src/worker.ts'), 'utf8')
    expect(service).toContain('export async function reconcilePendingAiBudgetSettlements')
    expect(service).toContain("rpc('record_ai_run_pending_settlement'")
    expect(service.indexOf("rpc('record_ai_run_pending_settlement'")).toBeLessThan(service.indexOf("rpc('get_ai_pricing_profile'"))
    expect(service.indexOf("rpc('record_ai_run_pending_settlement'")).toBeLessThan(service.indexOf(".select('provider,model,reserved_tokens,created_at')"))
    expect(service).toContain("usage.usageReported !== true")
    expect(service).toContain('const usageIsComplete = usage.usageReported === true')
    expect(service).toContain('usageReported: usage.usageReported === true')
    expect(service).toContain('inputTokens = usageIsComplete ? readNonNegativeInteger(usage.inputTokens) : null')
    expect(service).toContain('embeddingTokens = usageIsComplete ? readNonNegativeInteger(usage.embeddingTokens) : null')
    expect(service).toContain("safeAttribution(value, 80)")
    expect(service).toContain('providerRequestIds')
    expect(service).toContain(".not('pending_status', 'is', null)")
    expect(service).toContain("like('operation', 'workflow_node:%')")
    expect(service).toContain(".eq('status', 'reserved')")
    expect(service).toContain(".lt('created_at', olderThan)")
    expect(service).toContain(".lt('reconciliation_checked_at', olderThan)")
    expect(service).toContain("update({ reconciliation_checked_at: new Date().toISOString() })")
    expect(service).toContain(".select('run_id,org_id,pending_status,pending_actual_tokens,pending_usage,pending_settlement_at,reconciliation_checked_at')")
    expect(service).toContain(".select('run_id,org_id,reserved_tokens,created_at,operation,reconciliation_checked_at')")
    expect(service).toContain('.eq(\'reconciliation_checked_at\', expectedCheckedAt)')
    expect(service).toContain('.lt(\'reconciliation_checked_at\', olderThan)')
    expect(service).toContain('markReconciliationAttempt(String(pending.org_id), String(pending.run_id), String(pending.reconciliation_checked_at || \'\'))')
    expect(service).toContain(".order('reconciliation_checked_at', { ascending: true })")
    expect(service).toContain(".eq('execution_id', executionId)")
    expect(service).toContain("checkpoint.status !== 'success'")
    expect(service).toContain('reportedWorkflowAiUsageTokens(output, reservedTokens)')
    expect(service).toContain("extractAiUsageDetails(output)")
    expect(service).toContain("'completed'")
    expect(service).toContain('if (!checkpoint || checkpoint.status !== \'success\')')
    expect(worker).toContain('reconcilePendingAiBudgetSettlements')
    expect(worker).toContain('AI_BUDGET_RECONCILIATION_INTERVAL_MS')
    expect(worker).toContain('runAiBudgetReconciliationSweep()')
    expect(processWorker).toContain('stopExecutionWorker()')
  })
})


describe('atomic monthly AI budget enforcement', () => {
  test('monthly usage failures block reservations and no application-side precheck can race', () => {
    const limits = fs.readFileSync(path.join(root, 'src/lib/plan-limits.ts'), 'utf8')
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(limits).toContain('AiMonthlyUsageUnavailableError')
    expect(limits).toContain('blocking AI reservations')
    expect(budget).toContain('p_monthly_limit: monthly.max')
    expect(budget).toContain('p_monthly_since: getAiMonthStart()')
    expect(budget).not.toContain('monthly.used + requestedTokens')
  })

  test('the SQL reservation checks monthly usage under the organization budget row lock', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261208224630_atomic_monthly_ai_budget.sql'), 'utf8')
    expect(migration).toContain('reserve_ai_run_budget(p_org_id, p_run_id, p_requested_tokens)')
    expect(migration).toContain('v_monthly_used > p_monthly_limit')
    expect(migration).toContain('delete from public.ai_budget_reservations')
    expect(migration).toContain("'monthly_plan'")
    expect(migration).toContain('revoke all on function public.reserve_ai_run_budget(text,text,integer)')
    const runner = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')
    expect(runner).toContain('supabase/tests/0248_ai_monthly_budget_atomic.sql')
    expect(runner).toContain('scripts/test-ai-monthly-budget-concurrency.sh')
  })
})
