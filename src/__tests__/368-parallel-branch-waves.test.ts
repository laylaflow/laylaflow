import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { PARALLEL_BRANCH_WAVE_TYPES, isParallelBranchNode } from '@/services/execution-branch-policy'
import { isParallelPureNode } from '@/services/execution-parallel-policy'

const root = process.cwd()
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

const engine = read('src/services/execution-engine.ts')
const migration = read('supabase/migrations/0229_branch_parallel_node_start.sql')
const sqlTest = read('supabase/tests/0229_branch_parallel_node_start.sql')

describe('parallel branch wave policy', () => {
  test('admits the provider branch steps and local compute steps', () => {
    for (const type of ['http_request', 'slack_message', 'whatsapp_message', 'gmail_send', 'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation', 'custom_connector', 'integration_action', 'router', 'code', 'javascript', 'python', 'mapper', 'aggregator', 'convert']) {
      expect(isParallelBranchNode(type)).toBe(true)
    }
  })

  test('never admits pause-capable, child-run, budget-lifecycle or context-mutating steps', () => {
    for (const type of ['delay', 'wait', 'human_approval', 'manual_handoff', 'sub_workflow', 'openai_completion', 'ai_agent', 'rag_query', 'format_social', 'set_variable', 'transform', 'data_store', 'file', 'mcp_tool', 'respond_to_webhook', 'webhook_trigger', 'schedule_trigger', 'conversation_trigger', '', 'unknown_type']) {
      expect(isParallelBranchNode(type)).toBe(false)
    }
  })

  test('the pure policy still refuses provider steps — the two allowlists are disjoint by design', () => {
    // http_request GET stays outside the pure wave even though it joins branch waves.
    expect(isParallelPureNode('http_request', { method: 'GET' })).toBe(false)
    for (const type of ['slack_message', 'gmail_send', 'spreadsheet', 'integration_action', 'custom_connector']) {
      expect(isParallelPureNode(type, {})).toBe(false)
    }
    for (const type of ['formula', 'condition', 'merge']) {
      expect(isParallelPureNode(type, {})).toBe(true)
    }
  })
})

describe('branch wave start RPC contract', () => {
  test('the migration admits exactly the engine allowlist plus the pure transforms', () => {
    const notIn = migration.match(/not in \(([\s\S]*?)\) then/)
    expect(notIn).not.toBeNull()
    const sqlTypes = new Set([...(notIn![1].match(/'([a-z_]+)'/g) || [])].map(raw => raw.replace(/'/g, '')))
    expect(sqlTypes.size).toBeGreaterThanOrEqual(PARALLEL_BRANCH_WAVE_TYPES.size)
    for (const type of PARALLEL_BRANCH_WAVE_TYPES) expect(sqlTypes.has(type)).toBe(true)
    for (const type of ['formula', 'condition', 'merge']) expect(sqlTypes.has(type)).toBe(true)
    for (const type of ['delay', 'wait', 'human_approval', 'manual_handoff', 'sub_workflow', 'set_variable', 'transform', 'ai_agent', 'openai_completion']) {
      expect(sqlTypes.has(type)).toBe(false)
    }
  })

  test('the wave start is bounded, lease-fenced and transactionally inserts every node', () => {
    expect(migration).toContain('item_count < 2')
    expect(migration).toContain('item_count > 8')
    expect(migration).toContain('for update')
    expect(migration).toContain("execution_row.status <> 'running'")
    expect(migration).toContain('execution_row.worker_lease_id is distinct from p_worker_id')
    expect(migration).toContain("status = 'running'")
    expect(migration).toContain('worker_lease_id = p_worker_id')
    expect(migration).toContain('to service_role')
    expect(migration).toContain('from public, anon, authenticated')
  })

  test('the SQL regression proves a valid mixed wave, a wrong lease refusal and type refusals with rollback', () => {
    expect(sqlTest).toContain("array['formula','slack_message','http_request']")
    expect(sqlTest).toContain('wrong lease must not start a branch wave')
    expect(sqlTest).toContain("array['formula','human_approval']")
    expect(sqlTest).toContain("array['http_request','sub_workflow']")
    expect(sqlTest).toContain('invalid branch wave must roll back all node rows')
    expect(sqlTest).toContain('rollback;')
  })
})

describe('branch wave engine contract', () => {
  const branchStart = engine.indexOf("rpc('begin_branch_node_executions'")
  const branchEnd = engine.indexOf("rpc('begin_parallel_node_executions'")

  test('the scan keeps the contiguous ready prefix and its exclusions', () => {
    expect(engine).toContain('const candidatePure = isParallelPureNode(candidate.type, candidate.data) && readStepOnError(candidate.data) === \'stop\'')
    expect(engine).toContain('const candidateBranch = isParallelBranchNode(candidate.type)')
    expect(engine).toContain('readForEachSetting(candidate.data, candidate.type)')
    expect(engine).toContain('(loopEdgesBySource.get(candidateId)?.length ?? 0) > 0')
    // Snapshot resolution: the wave resolves once against the pre-wave
    // context, with approved social captions applied exactly like the
    // sequential path.
    expect(engine).toContain('applyApprovedSocialCaption(candidate, resolveWorkflowTemplates(candidate.data, context), nodes, edges, context)')
  })

  test('a wave is pure only when every member is a deterministic stop-route transform', () => {
    expect(engine).toContain("const waveIsPure = wave.every(item => isParallelPureNode(item.node.type, item.node.data) && readStepOnError(item.node.data) === 'stop')")
    expect(engine).toContain('if (!waveIsPure) {')
    expect(branchStart).toBeGreaterThan(-1)
    expect(branchEnd).toBeGreaterThan(branchStart)
  })

  test('branch members execute concurrently with their own resolved credentials', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain('runWaveMember(item, executionAbortController.signal)')
    expect(branch).toContain('await Promise.all([')
    expect(branch).toContain('await resolveNodeCredential(executionId, projectId, item.resolvedData, executionOrgId)')
    expect(branch).toContain('executeNodeWithSafeRetries(')
  })

  test('an abort during the wave records outcome-unknown for every member', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain('executionAbortController.signal.aborted')
    expect(branch).toContain("code: 'EXECUTION_OUTCOME_UNKNOWN'")
    expect(branch).toContain('An external side effect may have completed; review the provider before retrying.')
  })

  test('the commit is honest per member — no sibling is ever marked "not committed"', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).not.toContain('PARALLEL_WAVE_NOT_COMMITTED')
    expect(branch).not.toContain('PARALLEL_WAVE_ABORTED')
    expect(branch).toContain('nothing is ever marked') // rationale comment
    // Fail-last ordering: the commit loop (first failure handling) appears
    // before the run-fatal checkpoint, so every sibling's outcome is durably
    // recorded before the execution is failed.
    const firstFailureAt = branch.indexOf("errorRoute === 'fail'")
    const fatalCommitAt = branch.indexOf("rpc('fail_node_and_execution'")
    expect(firstFailureAt).toBeGreaterThan(-1)
    expect(fatalCommitAt).toBeGreaterThan(firstFailureAt)
  })

  test('routed failures follow the step\u2019s own error choice, exactly like the sequential path', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain("resolveErrorRoute(item.node.type, item.node.data, result.error, hasConnectedErrorPort(adjList.get(item.nodeId) || [], item.nodeId))")
    expect(branch).toContain("edge.sourceHandle === ERROR_PORT_HANDLE")
    expect(branch).toContain('failedStepOutput(result.error, result.output')
    expect(branch).toContain('ERROR_PORT_SELECTED')
  })

  test('successes checkpoint under the same fenced RPC and fold into the context in node-ID order', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain("rpc('checkpoint_node_success'")
    expect(branch).toContain('const nextContext = mergeWorkflowNodeOutput(context, item.nodeId, result.output)')
    expect(branch).toContain('const waveContext = context')
    expect(branch).toContain('completedOrSkipped.add(item.nodeId)')
  })

  test('the 4 MiB context cap applies to branch members too', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain('4 * 1024 * 1024')
    expect(branch).toContain('CONTEXT_TOO_LARGE')
  })

  test('a run-fatal branch failure marks the execution and emits the terminal event', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain("emitExecutionTerminalEvent({ executionId, orgId: executionOrgId, projectId, status: 'failed' })")
    expect(branch).toContain('hasError = true')
  })

  test('branch selection for condition and router members propagates like the sequential path', () => {
    const branch = engine.slice(branchStart, branchEnd)
    expect(branch).toContain("(item.node.type === 'condition' || item.node.type === 'router')")
    expect(branch).toContain('BRANCH_NOT_SELECTED')
  })
})
