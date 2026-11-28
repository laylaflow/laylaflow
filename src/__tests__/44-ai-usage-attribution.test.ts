import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

 describe('AI usage metadata attribution', () => {
  test('agent provider usage derives exact totals and fails closed on malformed or overflowing counters', () => {
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(orchestrator).toContain('const totalTokens = promptTokens === null || completionTokens === null ? null : sumProviderTokenCounts(promptTokens, completionTokens)')
    expect(orchestrator).toContain('totalTokens: totalTokens ?? 0')
    expect(orchestrator).toContain('cacheBreakdownKnown =')
    expect(orchestrator).toContain('sumProviderTokenCounts(input, output, read, write5m, write1h)')
    expect(orchestrator).toContain('promptTotal !== null && completionTotal !== null && requestTotal !== null')
    expect(orchestrator).toContain('totalTokens.usageReported = totalTokens.usageReported && response.usage.usageReported')
    expect(orchestrator).toContain('Number.MAX_SAFE_INTEGER')
    // Counters given as strings must be plain decimal digits.
    expect(orchestrator).toContain('/^\\d+$/.test(value.trim())')
  })

  test('durable agent audit records the provider that actually served a routed run', () => {
    const audit = fs.readFileSync(path.join(root, 'src/services/agent-run-audit.ts'), 'utf8')
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
    expect(audit).toContain("provider?: 'openai' | 'anthropic' | 'local'")
    expect(audit).toContain('...(params.provider ? { provider: params.provider } : {})')
    expect(route).toContain('{ provider: agentRunProvider(used.provider), model: used.model, routing: attempts }')
    expect(route).toContain('const lastAttempt = routeError?.attempts[routeError.attempts.length - 1]')
    expect(route).toContain('{ provider: agentRunProvider(lastAttempt.provider), model: lastAttempt.model }')
  })

  test('migration adds bounded metadata without storing prompt or credential fields', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0040_ai_usage_attribution.sql'), 'utf8')
    expect(migration).toContain('add column if not exists operation text')
    expect(migration).toContain('add column if not exists provider text')
    expect(migration).toContain('add column if not exists model text')
    expect(migration).toContain('ai_budget_reservations_operation_length_check')
    expect(migration).not.toContain('prompt text')
    expect(migration).not.toContain('api_key text')
  })

  test('reservation attribution is persisted before provider work and fails closed on metadata write errors', () => {
    const service = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(service).toContain('safeAttribution(attribution.operation, 80)')
    // Reservation and attribution now commit together in one RPC, so there is no separate write to fail
    // after the budget was charged; any error blocks the run.
    expect(service).toContain("rpc('reserve_ai_run_budget_with_attribution'")
    expect(service).toContain('p_operation: operation')
    expect(service).toContain('AI usage budget is unavailable; the run was blocked')
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
    expect(route.indexOf('reserveAiRunBudget(')).toBeGreaterThan(-1)
    expect(route.indexOf('reserveAiRunBudget(')).toBeLessThan(route.indexOf('attempt: (candidate) => createAgentRun('))
    // The router itself must reserve before every provider attempt (behaviour is covered in 83-ai-model-routing).
    const router = fs.readFileSync(path.join(root, 'src/services/ai-routing.ts'), 'utf8')
    expect(router.indexOf('await params.reserve(candidate, index)')).toBeLessThan(router.indexOf('await params.attempt(candidate, index)'))
    expect(route).toContain("operation: 'agent_playground'")
  })

  test('governance history exposes metadata only and renders attribution', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/governance/route.ts'), 'utf8')
    expect(route).toContain('operation: item.operation || \'ai_operation\'')
    expect(route).toContain('operation: item.operation')
    expect(route).not.toContain('prompt: item.')
    const ui = fs.readFileSync(path.join(root, 'src/components/settings/ai-governance-page.tsx'), 'utf8')
    expect(ui).toContain('Operation / model')
    expect(ui).toContain('entry.operation')
    expect(ui).toContain('entry.provider, entry.model')
  })

  test('direct AI routes and workflow nodes label the reservation category', () => {
    const files = [
      'src/app/api/v1/ai/rag/query/route.ts',
      'src/app/api/v1/ai/workflows/explain/route.ts',
      'src/app/api/v1/ai/workflows/generate/route.ts',
      'src/app/api/v1/ai/executions/debug/route.ts',
      'src/services/execution-engine.ts',
    ]
    for (const file of files) {
      const source = fs.readFileSync(path.join(root, file), 'utf8')
      expect(source).toContain('operation:')
      expect(source).toContain('reserveAiRunBudget(')
    }
  })
})


test('agent provider usage carries OpenAI cache-write lifetime counters through aggregation', () => {
  const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
  expect(orchestrator).toContain('usage.cache_write_30m_input_tokens')
  expect(orchestrator).toContain('usage.cache_write_12h_input_tokens')
  expect(orchestrator).toContain('cacheWrite30mTotal')
  expect(orchestrator).toContain('cacheWrite12hTotal')
  expect(orchestrator).toContain('cacheWrite30mTotal !== null && cacheWrite12hTotal !== null')
})


test('agent run persists every cache-write lifetime category into the durable budget settlement', () => {
  const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
  const audit = fs.readFileSync(path.join(root, 'src/services/agent-run-audit.ts'), 'utf8')
  const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')
  expect(orchestrator).toContain('cacheWrite30mInputTokens: number; cacheWrite12hInputTokens: number; usageReported: boolean')
  expect(audit).toContain('cacheWrite30mInputTokens: params.cacheWrite30mInputTokens')
  expect(audit).toContain('cacheWrite12hInputTokens: params.cacheWrite12hInputTokens')
  expect(route).toContain('cacheWrite30mInputTokens: result.totalTokens.cacheWrite30mInputTokens')
  expect(route).toContain('cacheWrite12hInputTokens: result.totalTokens.cacheWrite12hInputTokens')
})


test('all governed AI entry points persist cache lifetime counters and exact totals', () => {
  const routes = [
    'src/app/api/v1/ai/rag/query/route.ts',
    'src/app/api/v1/ai/workflows/explain/route.ts',
    'src/app/api/v1/ai/workflows/generate/route.ts',
    'src/app/api/v1/ai/executions/debug/route.ts',
  ]
  for (const file of routes) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    expect(source).toContain('cacheWrite30mInputTokens:')
    expect(source).toContain('cacheWrite12hInputTokens:')
  }
  const rag = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
  expect(rag).toContain('cacheWrite30mInputTokens: number; cacheWrite12hInputTokens: number')
  const node = fs.readFileSync(path.join(root, 'src/services/node-executors/integrations.ts'), 'utf8')
  expect(node).toContain("BigInt(spec.format === 'anthropic' ? cacheRead : 0)")
  expect(node).not.toContain('BigInt(cacheWrite30m) + BigInt(cacheWrite12h)')
  expect(node).toContain('cacheWrite30mInputTokens: cacheWrite30m')
  expect(node).toContain('cacheWrite12hInputTokens: cacheWrite12h')
  const integrations = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
  expect(integrations).toContain("integrationKey === 'anthropic' ? BigInt(cacheRead)")
  expect(integrations).not.toContain('BigInt(cacheWrite30m) + BigInt(cacheWrite12h)')
  expect(integrations).toContain('cacheWrite30mInputTokens: cacheWrite30m')
  expect(integrations).toContain('cacheWrite12hInputTokens: cacheWrite12h')
})


test('malformed supplied cache counters cannot be silently treated as zero usage', () => {
  const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
  expect(budget).toContain('const suppliedCountersValid =')
  expect(budget).toContain('suppliedCounterValuesValid(...cacheReadValues)')
  expect(budget).toContain('suppliedCounterValuesValid(...cacheWrite30mValues)')
  expect(budget).toContain('suppliedCounterValuesValid(...cacheWrite12hValues)')
  expect(budget).toContain('usageReported: usage.usageReported === false || !cacheMetadataValid || !tokenMetadataValid || !pricingDimensionsValid ? false : usage.usageReported as boolean | undefined,')
})
