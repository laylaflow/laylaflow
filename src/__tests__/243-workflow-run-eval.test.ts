/**
 * Run-level evaluation — the pure service ("AI you can approve", Play 3).
 *
 * The eval answers, per finished execution: what did every node do to the
 * outside world, did every approval-requiring write actually run behind a
 * human approval node, did schema-enforced AI steps hold their declared
 * output contract, and what did the run's AI steps cost. Canonical sources
 * stay canonical: side effects come from classifyNodeSideEffect /
 * isApprovalGuarded; guardrail facts come from the outputs the executors
 * wrote; cost facts come from the ai_budget_reservations ledger rows the
 * engine finalized. The eval never re-derives risk, re-prices a model, or
 * guesses a number the ledger left NULL — and a check it cannot support is
 * skipped (pass: null), never silently passed.
 */

import { describe, expect, test } from 'bun:test'
import { evaluateWorkflowRun, nodeExecutionIdFromRunId, type RunEvalDefinition, type RunEvalInput, type RunEvalAiCostRow, type RunEvalNodeRow } from '@/services/workflow-run-eval'

const EXEC_ID = 'exec-eval-1'

const execution = (over: Partial<RunEvalInput['execution']> = {}): RunEvalInput['execution'] => ({
  id: EXEC_ID,
  workflowId: 'wf-1',
  status: 'completed',
  triggeredBy: 'manual',
  workflowVersion: 4,
  durationMs: 1200,
  timeoutMs: 60_000,
  startedAt: '2026-11-22T10:00:00.000Z',
  finishedAt: '2026-11-22T10:00:01.200Z',
  error: null,
  ...over,
})

const definition = (over: Partial<RunEvalDefinition> = {}): RunEvalDefinition => ({
  nodes: [
    { id: 'trg', type: 'manual_trigger', data: {} },
    { id: 'appr', type: 'human_approval', data: { label: 'Approve deletion' } },
    { id: 'appr2', type: 'human_approval', data: { label: 'Approve the charge' } },
    { id: 'del', type: 'http_request', data: { method: 'DELETE', url: 'https://api.example.com/v1/items/1', label: 'Delete the item' } },
    { id: 'pay', type: 'integration_action', data: { integration: 'stripe', operation: 'create_charge', label: 'Charge the card' } },
    { id: 'llm', type: 'openai_completion', data: { model: 'gpt-4o', label: 'Summarize' } },
  ],
  edges: [
    { id: 'e1', source: 'trg', target: 'appr' },
    { id: 'e2', source: 'appr', target: 'del', sourceHandle: 'approved' },
    { id: 'e3', source: 'appr2', target: 'pay', sourceHandle: 'approved' },
    { id: 'e4', source: 'del', target: 'llm' },
  ],
  ...over,
})

const nodeRow = (over: Partial<RunEvalNodeRow> & { id: string; nodeId: string }): RunEvalNodeRow => ({
  nodeType: 'logic',
  status: 'success',
  durationMs: 100,
  retryCount: 0,
  maxRetries: 3,
  error: null,
  output: {},
  ...over,
})

const costRow = (over: Partial<RunEvalAiCostRow>): RunEvalAiCostRow => ({
  runId: `${EXEC_ID}:ne-llm:0`,
  operation: 'workflow_node:openai_completion',
  provider: 'openai',
  model: 'gpt-4o',
  reservedTokens: 1000,
  actualTokens: 900,
  status: 'completed',
  estimatedCostMicrousd: 2500,
  costStatus: 'priced',
  ...over,
})

const input = (over: Partial<RunEvalInput> = {}): RunEvalInput => ({
  execution: execution(),
  definition: definition(),
  definitionSource: 'execution_snapshot',
  nodeExecutions: [
    nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' }),
    nodeRow({ id: 'ne-appr', nodeId: 'appr', nodeType: 'human_approval' }),
    nodeRow({ id: 'ne-del', nodeId: 'del', nodeType: 'http_request' }),
    nodeRow({ id: 'ne-pay', nodeId: 'pay', nodeType: 'integration_action' }),
    nodeRow({ id: 'ne-llm', nodeId: 'llm', nodeType: 'openai_completion', output: { jsonSchemaEnforced: true, selfHealAttempts: 1, selfHealed: false } }),
  ],
  aiCostRows: [costRow({})],
  ...over,
})

const checkOf = (evaluated: ReturnType<typeof evaluateWorkflowRun>, id: string) => {
  const check = evaluated.checks.find(entry => entry.id === id)
  if (!check) throw new Error(`missing check ${id}`)
  return check
}

describe('run id → node attribution', () => {
  test('parses the engine\u2019s run id shape back to the node execution', () => {
    expect(nodeExecutionIdFromRunId(`${EXEC_ID}:ne-llm:0`, EXEC_ID)).toBe('ne-llm')
    expect(nodeExecutionIdFromRunId(`${EXEC_ID}:ne-llm:12`, EXEC_ID)).toBe('ne-llm')
  })

  test('refuses ids outside the execution prefix and malformed remainders', () => {
    expect(nodeExecutionIdFromRunId('other-exec:ne-llm:0', EXEC_ID)).toBeNull()
    expect(nodeExecutionIdFromRunId(EXEC_ID, EXEC_ID)).toBeNull()
    expect(nodeExecutionIdFromRunId(`${EXEC_ID}:`, EXEC_ID)).toBeNull()
  })
})

describe('a clean, fully-guarded run', () => {
  const evaluated = evaluateWorkflowRun(input())

  test('every applicable check passes and the verdict is clean', () => {
    expect(evaluated.summary.verdict).toBe('clean')
    expect(evaluated.summary.checksFailed).toBe(0)
    expect(evaluated.summary.checksSkipped).toBe(0)
    for (const check of evaluated.checks) expect(check.pass).toBe(true)
  })

  test('approval-guards reads the canonical classifier, not its own rules', () => {
    const del = evaluated.nodes.find(node => node.nodeId === 'del')
    expect(del?.sideEffect?.requiresApproval).toBe(true)
    expect(del?.sideEffect?.destructive).toBe(true)
    expect(del?.approvalGuarded).toBe(true)
    const pay = evaluated.nodes.find(node => node.nodeId === 'pay')
    expect(pay?.sideEffect?.financial).toBe(true)
    expect(pay?.approvalGuarded).toBe(true)
  })

  test('cost rows attribute to their node through the run id prefix and sums stay integer', () => {
    const llm = evaluated.nodes.find(node => node.nodeId === 'llm')
    expect(llm?.ai).toEqual({ provider: 'openai', model: 'gpt-4o', reservedTokens: 1000, actualTokens: 900, estimatedCostMicrousd: 2500, costStatus: 'priced' })
    expect(evaluated.aiCost.pricedCostMicrousd).toBe(2500)
    expect(evaluated.summary.pricedAiCostMicrousd).toBe(2500)
    expect(evaluated.summary.highestRiskTier).toBe('critical')
  })

  test('guardrail facts come from the executor output, and a single self-heal attempt is not a violation', () => {
    const llm = evaluated.nodes.find(node => node.nodeId === 'llm')
    expect(llm?.guardrail).toEqual({ schemaEnforced: true, selfHealAttempts: 1, selfHealed: false })
    expect(checkOf(evaluated, 'guardrails').pass).toBe(true)
  })
})

describe('an approval-requiring write that ran unguarded', () => {
  const unguarded = definition({
    edges: [
      { id: 'e1', source: 'trg', target: 'appr' },
      { id: 'e2', source: 'appr', target: 'del', sourceHandle: 'approved' },
      { id: 'e9', source: 'trg', target: 'pay' },
      { id: 'e4', source: 'del', target: 'llm' },
    ],
  })
  const evaluated = evaluateWorkflowRun(input({ definition: unguarded }))

  test('the approval-guards check fails and names the node', () => {
    const check = checkOf(evaluated, 'approval-guards')
    expect(check.pass).toBe(false)
    expect(check.detail).toContain('Charge the card')
  })

  test('a completed run with a failed check is attention, not failed', () => {
    expect(evaluated.summary.verdict).toBe('attention')
  })

  test('the guarded deletion still reads as guarded', () => {
    const del = evaluated.nodes.find(node => node.nodeId === 'del')
    expect(del?.approvalGuarded).toBe(true)
    const pay = evaluated.nodes.find(node => node.nodeId === 'pay')
    expect(pay?.approvalGuarded).toBe(false)
  })
})

describe('honest cost reporting', () => {
  test('unpriced models are counted and named, never priced', () => {
    const evaluated = evaluateWorkflowRun(input({
      aiCostRows: [
        costRow({}),
        costRow({ runId: `${EXEC_ID}:ne-llm:1`, model: 'mystery-model', estimatedCostMicrousd: null, costStatus: 'unpriced_model' }),
      ],
    }))
    expect(evaluated.aiCost.pricedCostMicrousd).toBe(2500)
    expect(evaluated.aiCost.runsUnpricedModel).toBe(1)
    expect(evaluated.aiCost.unpricedModels).toEqual(['mystery-model'])
    expect(checkOf(evaluated, 'ai-cost-pricing').pass).toBe(false)
    expect(checkOf(evaluated, 'ai-cost-pricing').detail).toContain('mystery-model')
    expect(checkOf(evaluated, 'ai-cost-pricing').detail).toContain('never guessed')
  })

  test('incomplete usage reporting keeps actual token totals NULL', () => {
    const evaluated = evaluateWorkflowRun(input({
      aiCostRows: [
        costRow({ actualTokens: 900 }),
        costRow({ runId: `${EXEC_ID}:ne-llm:1`, actualTokens: null, costStatus: 'usage_incomplete', estimatedCostMicrousd: null }),
      ],
    }))
    expect(evaluated.aiCost.actualTokensTotal).toBeNull()
    expect(evaluated.aiCost.runsUsageIncomplete).toBe(1)
  })

  test('unfinalized reservations fail budget hygiene honestly', () => {
    const evaluated = evaluateWorkflowRun(input({ aiCostRows: [costRow({ status: 'reserved' })] }))
    expect(checkOf(evaluated, 'ai-budget-finalization').pass).toBe(false)
    expect(evaluated.aiCost.runsUnfinalized).toBe(1)
  })

  test('mixed cost statuses on one node do not collapse into a single label', () => {
    const evaluated = evaluateWorkflowRun(input({
      aiCostRows: [
        costRow({}),
        costRow({ runId: `${EXEC_ID}:ne-llm:1`, estimatedCostMicrousd: null, costStatus: 'usage_incomplete' }),
      ],
    }))
    const llm = evaluated.nodes.find(node => node.nodeId === 'llm')
    expect(llm?.ai?.costStatus).toBe('mixed')
    expect(llm?.ai?.estimatedCostMicrousd).toBe(2500)
  })
})

describe('retry and outcome honesty', () => {
  test('a node that exhausted its retries fails the retry check', () => {
    const evaluated = evaluateWorkflowRun(input({
      nodeExecutions: [
        nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' }),
        nodeRow({ id: 'ne-pay', nodeId: 'pay', nodeType: 'integration_action', status: 'error', retryCount: 3, maxRetries: 3, error: { message: 'provider 502', code: 'PROVIDER_OUTCOME_UNKNOWN' } }),
      ],
      aiCostRows: [],
    }))
    const retry = checkOf(evaluated, 'retry-exhaustion')
    expect(retry.pass).toBe(false)
    expect(retry.detail).toContain('Charge the card')
    expect(evaluated.nodes.find(node => node.nodeId === 'pay')?.errorCode).toBe('PROVIDER_OUTCOME_UNKNOWN')
  })

  test('a completed run that carries error rows fails the completeness check', () => {
    const evaluated = evaluateWorkflowRun(input({
      nodeExecutions: [
        nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' }),
        nodeRow({ id: 'ne-del', nodeId: 'del', nodeType: 'http_request', status: 'error', error: { message: 'boom', code: 'HTTP_ERROR' } }),
      ],
      aiCostRows: [],
    }))
    expect(checkOf(evaluated, 'no-node-errors-on-success').pass).toBe(false)
    expect(evaluated.summary.verdict).toBe('attention')
  })

  test('a failed execution reports the failed node and verdict failed', () => {
    const evaluated = evaluateWorkflowRun(input({
      execution: execution({ status: 'failed', error: { message: 'Timeout while calling provider', code: 'EXEC_TIMEOUT' } }),
      nodeExecutions: [
        nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' }),
        nodeRow({ id: 'ne-del', nodeId: 'del', nodeType: 'http_request', status: 'timeout', error: { message: 'Timed out', code: 'NODE_TIMEOUT' } }),
      ],
      aiCostRows: [],
    }))
    expect(evaluated.summary.verdict).toBe('failed')
    const outcome = checkOf(evaluated, 'execution-outcome')
    expect(outcome.pass).toBe(false)
    expect(outcome.detail).toContain('Delete the item')
    expect(outcome.detail).toContain('Timeout while calling provider')
  })

  test('duration beyond the declared timeout fails the duration check', () => {
    const evaluated = evaluateWorkflowRun(input({ execution: execution({ durationMs: 120_000, timeoutMs: 60_000 }) }))
    expect(checkOf(evaluated, 'duration-within-timeout').pass).toBe(false)
  })
})

describe('guardrail violations', () => {
  test('a schema-enforced node that failed validation fails the guardrail check', () => {
    const evaluated = evaluateWorkflowRun(input({
      nodeExecutions: [
        nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' }),
        nodeRow({ id: 'ne-llm', nodeId: 'llm', nodeType: 'openai_completion', status: 'error', error: { message: 'Model output did not match the declared schema', code: 'JSON_SCHEMA_VALIDATION_FAILED' }, output: { jsonSchemaEnforced: true, selfHealAttempts: 4, selfHealed: true } }),
      ],
      aiCostRows: [],
    }))
    expect(checkOf(evaluated, 'guardrails').pass).toBe(false)
    const llm = evaluated.nodes.find(node => node.nodeId === 'llm')
    expect(llm?.guardrail?.selfHealAttempts).toBe(4)
    expect(llm?.guardrail?.selfHealed).toBe(true)
  })

  test('runs without declared schema enforcement skip the check instead of passing it', () => {
    const evaluated = evaluateWorkflowRun(input({
      nodeExecutions: [nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' })],
      aiCostRows: [],
    }))
    const check = checkOf(evaluated, 'guardrails')
    expect(check.pass).toBeNull()
    expect(evaluated.summary.checksSkipped).toBeGreaterThanOrEqual(1)
  })
})

describe('definition unavailability is honest, never guessed', () => {
  test('without a snapshot the approval check is skipped and classes are flagged approximate', () => {
    const evaluated = evaluateWorkflowRun(input({ definition: null, definitionSource: 'unavailable', nodeExecutions: [nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' })], aiCostRows: [] }))
    expect(checkOf(evaluated, 'approval-guards').pass).toBeNull()
    expect(evaluated.definitionSource).toBe('unavailable')
    expect(evaluated.nodes.length).toBe(1)
    expect(evaluated.summary.checksSkipped).toBeGreaterThanOrEqual(3)
  })

  test('the current-definition fallback is carried through as its own source', () => {
    const evaluated = evaluateWorkflowRun(input({ definitionSource: 'current_definition' }))
    expect(evaluated.definitionSource).toBe('current_definition')
  })
})

describe('the report never echoes raw node output', () => {
  test('secrets in output stay out of the serialized report', () => {
    const evaluated = evaluateWorkflowRun(input({
      nodeExecutions: [
        nodeRow({ id: 'ne-trg', nodeId: 'trg', nodeType: 'manual_trigger' }),
        nodeRow({ id: 'ne-llm', nodeId: 'llm', nodeType: 'openai_completion', output: { jsonSchemaEnforced: true, selfHealAttempts: 0, text: 'SECRET-PAYLOAD', api_key: 'SECRET-KEY' } }),
      ],
    }))
    const serialized = JSON.stringify(evaluated)
    expect(serialized).not.toContain('SECRET-PAYLOAD')
    expect(serialized).not.toContain('SECRET-KEY')
  })
})
