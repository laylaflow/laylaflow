import { checkPlanLimit } from '@/lib/plan-limits'
import { tokenMayUseWorkflow } from '@/services/token-workflow-allowlist'
import { createHandlers, badRequest, created, notFound, ok, verifyOrgAccess, rateLimited, serviceUnavailable, forbidden } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { startExecution } from '@/services/execution-engine'
import { checkRateLimit } from '@/services/rate-limiter'
import { redactSensitive } from '@/lib/redaction'
import { readBoundedRequestJson } from '@/services/http-utils'
import { decodeSensitiveField } from '@/services/data-encryption'
import { stepsBlockingTestRun } from '@/services/workflow-test-policy'

const operators = new Set(['exists', 'equals', 'not_equals', 'contains', 'greater_than', 'less_than'])
function readPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => {
    if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, key)) return undefined
    return (current as Record<string, unknown>)[key]
  }, value)
}
function evaluate(actual: unknown, operator: string, expected: unknown): boolean {
  if (operator === 'exists') return actual !== undefined && actual !== null
  if (operator === 'equals') return JSON.stringify(actual) === JSON.stringify(expected)
  if (operator === 'not_equals') return JSON.stringify(actual) !== JSON.stringify(expected)
  if (operator === 'contains') return typeof actual === 'string' ? actual.includes(String(expected)) : Array.isArray(actual) && actual.some(item => JSON.stringify(item) === JSON.stringify(expected))
  if (operator === 'greater_than') return typeof actual === 'number' && typeof expected === 'number' && actual > expected
  if (operator === 'less_than') return typeof actual === 'number' && typeof expected === 'number' && actual < expected
  return false
}

const handlers = createHandlers({
  async POST(req, ctx, params) {
    try {
      const limit = await checkRateLimit(`workflow-test:${ctx.userId}`, 10, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      // Fail closed — a test run starts a real execution that spends AI budget.
      return serviceUnavailable('Test runner rate limiter unavailable')
    }
    const workflow = await verifyOrgAccess('workflows', params.id, ctx.orgId)
    if (!(await tokenMayUseWorkflow(ctx, params.id))) return forbidden('This API token is not allowed to use this workflow')
    if (!workflow) return notFound('Workflow not found')
    let body: unknown
    try { body = await readBoundedRequestJson(req, 4 * 1024 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Expected a JSON object')
    const input = (body as Record<string, unknown>).input
    const assertions = (body as Record<string, unknown>).assertions
    if (!input || typeof input !== 'object' || Array.isArray(input) || Buffer.byteLength(JSON.stringify(input), 'utf8') > 500_000) return badRequest('Test input must be a JSON object no larger than 500 KB')
    if (!Array.isArray(assertions) || assertions.length < 1 || assertions.length > 50 || Buffer.byteLength(JSON.stringify(assertions), 'utf8') > 65_536) return badRequest('Provide between 1 and 50 assertions totaling no more than 64 KB')
    for (const item of assertions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return badRequest('Each assertion must be an object')
      const assertion = item as Record<string, unknown>
      if (typeof assertion.nodeId !== 'string' || assertion.nodeId.length > 100 || typeof assertion.path !== 'string' || !/^[A-Za-z0-9_$.[\]-]{1,300}$/.test(assertion.path) || typeof assertion.operator !== 'string' || !operators.has(assertion.operator)) return badRequest('Assertion requires a valid nodeId, output path, and supported operator')
      if (assertion.operator !== 'exists' && !Object.prototype.hasOwnProperty.call(assertion, 'expected')) return badRequest('Assertion expected value is required for this operator')
    }
    if (!workflow.is_valid) return badRequest('The saved workflow definition is invalid and cannot be tested')
    const definition = workflow.definition as { nodes?: Array<{ id: string; type: string; data?: Record<string, unknown> }> } | null
    const nodes = Array.isArray(definition?.nodes) ? definition.nodes : []
    const blockers = stepsBlockingTestRun(nodes)
    if (blockers.length > 0) {
      return badRequest(`This test would perform real actions, so it was not started: ${blockers.map(blocker => `step "${blocker.nodeId}" (${blocker.type}): ${blocker.why}`).join(' | ')}. Remove these steps or test them individually.`)
    }
    // A test run is a real execution, so it is held to the same monthly run limit.
    const plan = await checkPlanLimit(ctx.orgId)
    if (!plan.allowed) return badRequest(plan.reason ?? 'Plan run limit reached')
    let executionId: string
    try {
      executionId = await startExecution({ workflowId: params.id, projectId: String(workflow.project_id), userId: ctx.userId, triggeredBy: 'test', triggerData: input as Record<string, unknown>, requireActive: false })
    } catch (error) {
      return badRequest(error instanceof Error ? error.message : 'Could not start workflow test execution')
    }
    const { data, error } = await supabaseAdmin.from('workflow_test_runs').insert({ workflow_id: params.id, project_id: workflow.project_id, execution_id: executionId, created_by: ctx.userId, input_payload: input, assertions, status: 'pending' }).select('id,execution_id,status,created_at').single()
    if (error || !data) throw error || new Error('Failed to persist workflow test run')
    return created(data)
  },

  async GET(_req, ctx, params) {
    const workflow = await verifyOrgAccess('workflows', params.id, ctx.orgId)
    if (!workflow) return notFound('Workflow not found')
    const { data, error } = await supabaseAdmin.from('workflow_test_runs').select('id,execution_id,input_payload,assertions,status,assertion_results,created_at,completed_at').eq('workflow_id', params.id).order('created_at', { ascending: false }).limit(50)
    if (error) throw error
    const rows = data || []
    const pending = rows.filter(row => row.status === 'pending')
    for (const test of pending) {
      const { data: execution } = await supabaseAdmin.from('executions').select('status,finished_at').eq('id', test.execution_id).maybeSingle()
      if (!execution || !['completed', 'failed', 'timeout', 'cancelled'].includes(String(execution.status))) continue
      let results: Array<Record<string, unknown>> = []
      if (execution.status === 'completed') {
        const { data: nodes, error: nodeError } = await supabaseAdmin.from('node_executions').select('node_id,status,output').eq('execution_id', test.execution_id).order('started_at', { ascending: true })
        if (nodeError) throw nodeError
        const byNode = new Map((nodes || []).map(node => [String(node.node_id), { ...node, output: decodeSensitiveField('node_executions', 'output', node.output) }]))
        results = (test.assertions as Array<Record<string, unknown>>).map(assertion => {
          const node = byNode.get(String(assertion.nodeId))
          const actual = node && node.status === 'success' ? readPath(node.output, String(assertion.path)) : undefined
          const passed = Boolean(node && node.status === 'success' && evaluate(actual, String(assertion.operator), assertion.expected))
          return { nodeId: assertion.nodeId, path: assertion.path, operator: assertion.operator, passed, actual: redactSensitive(actual), message: !node ? 'Node did not execute' : node.status !== 'success' ? `Node status: ${node.status}` : passed ? 'Assertion passed' : 'Assertion did not match' }
        })
      }
      const status = execution.status !== 'completed' ? 'execution_failed' : results.every(result => result.passed) ? 'passed' : 'failed'
      await supabaseAdmin.from('workflow_test_runs').update({ status, assertion_results: results, completed_at: execution.finished_at || new Date().toISOString() }).eq('id', test.id).eq('status', 'pending')
      test.status = status
      test.assertion_results = results
      test.completed_at = execution.finished_at
    }
    return ok(rows.map(row => ({ ...row, input_payload: redactSensitive(row.input_payload), assertion_results: redactSensitive(row.assertion_results) })))
  },
})
export const { GET, POST } = handlers
