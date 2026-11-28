/**
 * Run-level evaluation — "AI you can approve" (Play 3).
 *
 * Track 3 answered the per-draft question and the portfolio answered the
 * org-wide one. This service answers the per-run question: after a workflow
 * execution finishes, what did it actually do to the outside world, what did
 * its AI steps cost, and did every promise the publish gate demanded hold at
 * run time?
 *
 * Canonical sources stay canonical. Every per-node side effect comes from
 * classifyNodeSideEffect / isApprovalGuarded (workflow-side-effects.ts) — the
 * same aggregate a draft review, the portfolio scan and the publish gate
 * use. Guardrail facts (schema enforcement, self-heal attempts) are read from
 * the node outputs the executors already wrote (ai-llm-guardrails). Cost
 * facts come from the ai_budget_reservations ledger rows the execution
 * engine already finalized — the eval never re-prices a model and never
 * guesses a number the ledger left NULL.
 *
 * Pure: no DB, no HTTP, no env, no clock. The route hands it already
 * decoded and redacted rows; the service keeps no raw node output in the
 * report and never echoes prompt/response text.
 */

import {
  classifyNodeSideEffect,
  isApprovalGuarded,
  type MinimalEdge,
  type MinimalWorkflowNode,
  type NodeSideEffect,
} from './workflow-side-effects'

export const RUN_EVAL_MAX_NODES = 250

export interface RunEvalExecution {
  id: string
  workflowId: string
  status: string
  triggeredBy: string
  workflowVersion: number | null
  durationMs: number | null
  timeoutMs: number | null
  startedAt: string | null
  finishedAt: string | null
  /** Already decoded and redacted by the route. The eval reads .message/.code only. */
  error: unknown
}

export interface RunEvalNodeRow {
  /** node_executions.id — ledger run ids embed it, so cost rows map back through it. */
  id: string
  nodeId: string
  nodeType: string
  status: string
  durationMs: number | null
  retryCount: number
  maxRetries: number
  /** Already decoded and redacted by the route. The eval reads .message/.code only. */
  error: unknown
  /** Already decoded and redacted by the route. The eval reads typed guardrail/usage facts only. */
  output: Record<string, unknown>
}

export interface RunEvalAiCostRow {
  runId: string
  operation: string
  provider: string | null
  model: string | null
  reservedTokens: number
  actualTokens: number | null
  status: string
  estimatedCostMicrousd: number | null
  costStatus: string
}

export interface RunEvalDefinition {
  nodes: MinimalWorkflowNode[]
  edges: MinimalEdge[]
}

export interface RunEvalInput {
  execution: RunEvalExecution
  /** The definition the run actually executed, when the snapshot exists. */
  definition: RunEvalDefinition | null
  definitionSource: 'execution_snapshot' | 'current_definition' | 'unavailable'
  nodeExecutions: RunEvalNodeRow[]
  aiCostRows: RunEvalAiCostRow[]
}

export interface RunEvalNode {
  nodeExecutionId: string
  nodeId: string
  nodeType: string
  label: string
  status: string
  durationMs: number | null
  retryCount: number
  maxRetries: number
  errorMessage: string | null
  errorCode: string | null
  sideEffect: NodeSideEffect | null
  sideEffectApproximate: boolean
  approvalGuarded: boolean | null
  ai: {
    provider: string | null
    model: string | null
    reservedTokens: number
    actualTokens: number | null
    estimatedCostMicrousd: number | null
    costStatus: string
  } | null
  guardrail: {
    schemaEnforced: boolean
    selfHealAttempts: number
    selfHealed: boolean
  } | null
}

export interface RunEvalAiCost {
  runsTotal: number
  runsPriced: number
  runsUnpricedModel: number
  runsUsageIncomplete: number
  runsUnfinalized: number
  reservedTokensTotal: number
  actualTokensTotal: number | null
  /** Sum over priced rows only. Unpriced and incomplete runs are counted, never priced. */
  pricedCostMicrousd: number
  unpricedModels: string[]
}

export interface RunEvalCheck {
  id: string
  label: string
  /** true = held; false = violated; null = not evaluable from the evidence at hand. */
  pass: boolean | null
  detail: string
}

export interface WorkflowRunEval {
  execution: {
    id: string
    workflowId: string
    status: string
    triggeredBy: string
    workflowVersion: number | null
    durationMs: number | null
    startedAt: string | null
    finishedAt: string | null
  }
  definitionSource: RunEvalInput['definitionSource']
  nodes: RunEvalNode[]
  aiCost: RunEvalAiCost
  checks: RunEvalCheck[]
  summary: {
    checksPassed: number
    checksFailed: number
    checksSkipped: number
    highestRiskTier: 'none' | 'low' | 'medium' | 'high' | 'critical'
    pricedAiCostMicrousd: number
    verdict: 'clean' | 'attention' | 'failed'
  }
}

const RISK_ORDER: Array<WorkflowRunEval['summary']['highestRiskTier']> = ['none', 'low', 'medium', 'high', 'critical']

const FAILED_STATUSES = new Set(['failed', 'timeout', 'cancelled', 'interrupted'])

function errorMessageOf(error: unknown): { message: string | null; code: string | null } {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return { message: null, code: null }
  const record = error as Record<string, unknown>
  const message = typeof record.message === 'string' ? record.message : null
  const code = typeof record.code === 'string' ? record.code : null
  return { message, code }
}

function highestTierOf(tiers: Array<NodeSideEffect['riskTier']>): WorkflowRunEval['summary']['highestRiskTier'] {
  let highest: WorkflowRunEval['summary']['highestRiskTier'] = 'none'
  for (const tier of tiers) {
    if (RISK_ORDER.indexOf(tier) > RISK_ORDER.indexOf(highest)) highest = tier
  }
  return highest
}

/**
 * Ledger run ids for workflow AI steps are `${executionId}:${nodeExecId}:${index}`
 * (execution-engine.ts). Parse the node-execution id back out so cost rows can
 * be attributed to the node row that produced them. Rows that do not belong to
 * this execution's prefix were already filtered by the route's LIKE query; a
 * malformed remainder is reported as unattributed rather than guessed.
 */
export function nodeExecutionIdFromRunId(runId: string, executionId: string): string | null {
  if (!runId.startsWith(`${executionId}:`)) return null
  const rest = runId.slice(executionId.length + 1)
  const parts = rest.split(':')
  if (parts.length < 2 || !parts[0]) return null
  return parts[0]
}

function guardrailFactsOf(output: Record<string, unknown>): RunEvalNode['guardrail'] {
  if (output.jsonSchemaEnforced !== true) return null
  const attemptsRaw = output.selfHealAttempts
  const attempts = typeof attemptsRaw === 'number' && Number.isSafeInteger(attemptsRaw) && attemptsRaw >= 0 ? attemptsRaw : null
  if (attempts === null) return null
  return {
    schemaEnforced: true,
    selfHealAttempts: attempts,
    selfHealed: output.selfHealed === true || attempts > 1,
  }
}

function aiFactsOf(costs: RunEvalAiCostRow[]): RunEvalNode['ai'] {
  if (!costs.length) return null
  const reserved = costs.reduce((sum, cost) => sum + cost.reservedTokens, 0)
  const actualParts = costs.map(cost => cost.actualTokens)
  const actual = actualParts.every(part => typeof part === 'number') ? (actualParts as number[]).reduce((sum, part) => sum + part, 0) : null
  const pricedTotal = costs
    .filter(cost => cost.costStatus === 'priced' && typeof cost.estimatedCostMicrousd === 'number')
    .reduce((sum, cost) => sum + (cost.estimatedCostMicrousd as number), 0)
  const statusSet = new Set(costs.map(cost => cost.costStatus))
  const costStatus = statusSet.size === 1 ? costs[0].costStatus : 'mixed'
  const providers = new Set(costs.map(cost => cost.provider).filter(Boolean) as string[])
  const models = new Set(costs.map(cost => cost.model).filter(Boolean) as string[])
  return {
    provider: providers.size === 1 ? costs[0].provider : null,
    model: models.size === 1 ? costs[0].model : null,
    reservedTokens: reserved,
    actualTokens: actual,
    estimatedCostMicrousd: pricedTotal,
    costStatus,
  }
}

function aiCostSummary(rows: RunEvalAiCostRow[]): RunEvalAiCost {
  const summary: RunEvalAiCost = {
    runsTotal: rows.length,
    runsPriced: 0,
    runsUnpricedModel: 0,
    runsUsageIncomplete: 0,
    runsUnfinalized: 0,
    reservedTokensTotal: 0,
    actualTokensTotal: null,
    pricedCostMicrousd: 0,
    unpricedModels: [],
  }
  const actualParts: number[] = []
  const unpriced = new Set<string>()
  for (const row of rows) {
    summary.reservedTokensTotal += row.reservedTokens
    if (typeof row.actualTokens === 'number') actualParts.push(row.actualTokens)
    if (row.status === 'reserved') summary.runsUnfinalized += 1
    if (row.costStatus === 'priced' && typeof row.estimatedCostMicrousd === 'number') {
      summary.runsPriced += 1
      summary.pricedCostMicrousd += row.estimatedCostMicrousd
    } else if (row.costStatus === 'unpriced_model') {
      summary.runsUnpricedModel += 1
      if (row.model) unpriced.add(row.model)
    } else if (row.costStatus === 'usage_incomplete') {
      summary.runsUsageIncomplete += 1
    }
  }
  summary.actualTokensTotal = actualParts.length === rows.length ? actualParts.reduce((sum, part) => sum + part, 0) : null
  summary.unpricedModels = [...unpriced].sort()
  return summary
}

export function evaluateWorkflowRun(input: RunEvalInput): WorkflowRunEval {
  const { execution, nodeExecutions, aiCostRows } = input
  const definition = input.definition
  const definitionNodeById = new Map((definition?.nodes || []).map(node => [node.id, node]))
  const edges = definition?.edges || []

  const nodes: RunEvalNode[] = nodeExecutions.slice(0, RUN_EVAL_MAX_NODES).map(row => {
    const snapshotNode = definitionNodeById.get(row.nodeId)
    const classifyNode: MinimalWorkflowNode = snapshotNode
      ? { id: snapshotNode.id, type: snapshotNode.type, data: snapshotNode.data }
      : { id: row.nodeId, type: row.nodeType, data: {} }
    const sideEffect = classifyNodeSideEffect(classifyNode)
    const { message, code } = errorMessageOf(row.error)
    const nodeCosts = aiCostRows.filter(cost => nodeExecutionIdFromRunId(cost.runId, execution.id) === row.id)
    return {
      nodeExecutionId: row.id,
      nodeId: row.nodeId,
      nodeType: row.nodeType,
      label: typeof snapshotNode?.data?.label === 'string' && snapshotNode.data.label ? snapshotNode.data.label : row.nodeType,
      status: row.status,
      durationMs: row.durationMs,
      retryCount: row.retryCount,
      maxRetries: row.maxRetries,
      errorMessage: message,
      errorCode: code,
      sideEffect,
      sideEffectApproximate: !snapshotNode,
      approvalGuarded: definition ? isApprovalGuarded(definition.nodes, edges, row.nodeId) : null,
      ai: aiFactsOf(nodeCosts),
      guardrail: guardrailFactsOf(row.output),
    }
  })

  const aiCost = aiCostSummary(aiCostRows)

  const checks: RunEvalCheck[] = []

  // 1. The run's own outcome.
  const executionFailed = FAILED_STATUSES.has(execution.status)
  const firstFailedNode = nodes.find(node => node.status === 'error' || node.status === 'timeout')
  checks.push({
    id: 'execution-outcome',
    label: 'Execution outcome',
    pass: execution.status === 'completed',
    detail: executionFailed
      ? `Run ended ${execution.status}${firstFailedNode ? ` at ${firstFailedNode.label}` : ''}${execution.error && typeof execution.error === 'object' && errorMessageOf(execution.error).message ? `: ${errorMessageOf(execution.error).message}` : ''}`
      : `Run ended ${execution.status}`,
  })

  // 2. Every approval-requiring write that ran was guarded by a human approval node.
  if (definition) {
    const unguardedWrites = nodes.filter(node => node.sideEffect?.requiresApproval && node.approvalGuarded === false)
    checks.push({
      id: 'approval-guards',
      label: 'Approval-requiring writes ran behind a human approval node',
      pass: unguardedWrites.length === 0,
      detail: unguardedWrites.length
        ? `${unguardedWrites.length} approval-requiring write(s) executed without a human_approval predecessor: ${unguardedWrites.map(node => node.label).join(', ')}`
        : 'Every executed approval-requiring write had a human_approval node immediately before it',
    })
  } else {
    checks.push({
      id: 'approval-guards',
      label: 'Approval-requiring writes ran behind a human approval node',
      pass: null,
      detail: 'Not evaluable — the executed definition snapshot is unavailable for this run',
    })
  }

  // 3. No node exhausted its retries.
  const exhausted = nodes.filter(node => node.status !== 'success' && node.retryCount >= node.maxRetries && node.maxRetries > 0)
  checks.push({
    id: 'retry-exhaustion',
    label: 'No node exhausted its retries',
    pass: exhausted.length === 0,
    detail: exhausted.length
      ? `${exhausted.length} node(s) used all ${exhausted[0].maxRetries} retries and still ended ${exhausted[0].status}: ${exhausted.map(node => node.label).join(', ')}`
      : 'Every node finished within its retry budget',
  })

  // 4. Guardrails: schema-enforced AI nodes held their declared output contract.
  const guarded = nodes.filter(node => node.guardrail)
  if (guarded.length) {
    const violated = nodes.filter(node => node.errorCode === 'JSON_SCHEMA_VALIDATION_FAILED' || node.errorCode === 'INVALID_JSON_SCHEMA')
    const healed = guarded.filter(node => node.guardrail?.selfHealed)
    checks.push({
      id: 'guardrails',
      label: 'Schema-enforced AI nodes held their declared output contract',
      pass: violated.length === 0,
      detail: violated.length
        ? `${violated.length} schema-enforced AI node(s) failed output validation: ${violated.map(node => node.label).join(', ')}`
        : `${guarded.length} schema-enforced AI step(s) validated${healed.length ? ` (${healed.length} needed a self-heal retry)` : ''}`,
    })
  } else {
    checks.push({
      id: 'guardrails',
      label: 'Schema-enforced AI nodes held their declared output contract',
      pass: null,
      detail: 'No AI step in this run declared JSON schema enforcement',
    })
  }

  // 5. Budget ledger hygiene: nothing was left reserved.
  if (aiCostRows.length) {
    checks.push({
      id: 'ai-budget-finalization',
      label: 'Every AI reservation was finalized in the budget ledger',
      pass: aiCost.runsUnfinalized === 0,
      detail: aiCost.runsUnfinalized
        ? `${aiCost.runsUnfinalized} reservation(s) still hold reserved tokens — they stay debt until reconciliation finalizes them`
        : `${aiCost.runsTotal} AI reservation(s) finalized`,
    })
  } else {
    checks.push({
      id: 'ai-budget-finalization',
      label: 'Every AI reservation was finalized in the budget ledger',
      pass: null,
      detail: 'No AI reservations exist for this run',
    })
  }

  // 6. Pricing transparency: what the run spent is known, or honestly NULL.
  if (aiCostRows.some(row => row.status === 'completed')) {
    const unpriced = aiCost.runsUnpricedModel + aiCost.runsUsageIncomplete
    checks.push({
      id: 'ai-cost-pricing',
      label: 'Every completed AI step has a known price',
      pass: unpriced === 0,
      detail: unpriced
        ? `${unpriced} completed AI step(s) could not be priced${aiCost.runsUnpricedModel ? ` (unknown model pricing: ${aiCost.unpricedModels.join(', ') || 'unlisted'})` : ''}${aiCost.runsUsageIncomplete ? ` (${aiCost.runsUsageIncomplete} with incomplete usage reporting)` : ''} — cost stays NULL, never guessed`
        : `All ${aiCost.runsPriced} completed AI step(s) priced against the pricing catalog`,
    })
  } else {
    checks.push({
      id: 'ai-cost-pricing',
      label: 'Every completed AI step has a known price',
      pass: null,
      detail: 'No completed AI steps in this run',
    })
  }

  // 7. Duration inside the declared timeout, when both are known.
  if (execution.timeoutMs && execution.durationMs !== null) {
    checks.push({
      id: 'duration-within-timeout',
      label: 'Run finished inside its declared timeout',
      pass: execution.durationMs <= execution.timeoutMs,
      detail: `${execution.durationMs}ms of a ${execution.timeoutMs}ms budget`,
    })
  } else {
    checks.push({
      id: 'duration-within-timeout',
      label: 'Run finished inside its declared timeout',
      pass: null,
      detail: 'Not evaluable — duration or timeout was not recorded',
    })
  }

  // 8. Completeness: a completed run must not carry error/timeout node rows.
  if (execution.status === 'completed') {
    const badNodes = nodes.filter(node => node.status === 'error' || node.status === 'timeout')
    checks.push({
      id: 'no-node-errors-on-success',
      label: 'A completed run carries no failed node',
      pass: badNodes.length === 0,
      detail: badNodes.length
        ? `Run reports completed but ${badNodes.length} node(s) ended error/timeout: ${badNodes.map(node => node.label).join(', ')}`
        : 'All node rows succeeded',
    })
  } else {
    checks.push({
      id: 'no-node-errors-on-success',
      label: 'A completed run carries no failed node',
      pass: null,
      detail: `Run ended ${execution.status} — outcome check covers it`,
    })
  }

  const applicable = checks.filter(check => check.pass !== null)
  const checksPassed = applicable.filter(check => check.pass === true).length
  const checksFailed = applicable.length - checksPassed
  const checksSkipped = checks.length - applicable.length
  const verdict: WorkflowRunEval['summary']['verdict'] = executionFailed
    ? 'failed'
    : checksFailed > 0
      ? 'attention'
      : 'clean'

  return {
    execution: {
      id: execution.id,
      workflowId: execution.workflowId,
      status: execution.status,
      triggeredBy: execution.triggeredBy,
      workflowVersion: execution.workflowVersion,
      durationMs: execution.durationMs,
      startedAt: execution.startedAt,
      finishedAt: execution.finishedAt,
    },
    definitionSource: input.definitionSource,
    nodes,
    aiCost,
    checks,
    summary: {
      checksPassed,
      checksFailed,
      checksSkipped,
      highestRiskTier: highestTierOf(nodes.map(node => node.sideEffect?.riskTier).filter(Boolean) as Array<NodeSideEffect['riskTier']>),
      pricedAiCostMicrousd: aiCost.pricedCostMicrousd,
      verdict,
    },
  }
}
