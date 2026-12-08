import { z } from 'zod'
import { getOrgProjectIds, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { parseNodeTestRequest } from '@/lib/node-test'
import { redactSensitive, sanitizeErrorMessage } from '@/lib/redaction'
import { writeAuditLog } from '@/services/audit-log'
import { startExecution } from '@/services/execution-engine'
import { firstFailure, loadExecutionSteps, type ExecutionStepView } from '@/services/execution-steps'
import { runNodeTest, type NodeTestOutcome } from '@/services/node-test-runner'
import { checkRateLimit } from '@/services/rate-limiter'
import { classifyNodeSideEffect } from '@/services/workflow-side-effects'
import type { WorkflowDefinition } from '@/lib/types'
import { McpToolError, type McpToolDefinition } from './mcp-protocol'

/**
 * MCP tools for trying out what an assistant builds: one step on stand-in data, the whole draft with
 * sample input, and a list of recent runs. A test never sends, posts or writes to another app: a
 * workflow that has such a step is refused, with the steps named, so a person decides when it goes live.
 */

const TERMINAL = new Set(['completed', 'failed', 'timeout', 'cancelled'])
/** Steps whose effect cannot be seen from the definition alone. They can reach other apps or workflows. */
/** Steps that run code on our own servers. People may test them in the app; assistants may not. */
export const MCP_NEVER_TESTED_TYPES: ReadonlySet<string> = new Set(['python'])
export const MCP_NEVER_TESTED_WHY = 'It runs Python on the server, and Python tests are not allowed through an assistant connection. A person can test it in LaylaFlow.'
export const MCP_NO_OUTBOUND_WHY = 'It sends a request to an address typed into the step, and a test run could carry organization data (variables, earlier results) to that address. A person can test it in LaylaFlow.'

/** Why a step may not be tested through an assistant connection, or null when it may. */
export function neverTestedReason(node: { type?: unknown; data?: Record<string, unknown> }): string | null {
  const type = String(node.type ?? '')
  if (MCP_NEVER_TESTED_TYPES.has(type)) return MCP_NEVER_TESTED_WHY
  if (type === 'http_request') return MCP_NO_OUTBOUND_WHY
  if (type === 'file' && node.data?.operation === 'download') return MCP_NO_OUTBOUND_WHY
  return null
}
const OPAQUE_TYPES = new Set(['sub_workflow', 'mcp_tool', 'custom_connector', 'custom_connector_action'])

export interface TestableNode { id: string; type: string; data?: Record<string, unknown> }

/** The steps that stop a draft being test-run: ones that write to other apps, and ones we cannot inspect. */
export function stepsBlockingTestRun(nodes: TestableNode[]): Array<{ nodeId: string; type: string; why: string }> {
  const blockers: Array<{ nodeId: string; type: string; why: string }> = []
  for (const node of nodes) {
    const never = neverTestedReason(node)
    if (never) { blockers.push({ nodeId: node.id, type: node.type, why: never }); continue }
    if (OPAQUE_TYPES.has(node.type)) { blockers.push({ nodeId: node.id, type: node.type, why: 'It can call another workflow or service, so a test run cannot promise it changes nothing.' }); continue }
    const effect = classifyNodeSideEffect({ type: node.type, data: node.data ?? {} } as Parameters<typeof classifyNodeSideEffect>[0])
    if (effect.effect === 'external_write') blockers.push({ nodeId: node.id, type: node.type, why: effect.summary || 'It writes to another app.' })
  }
  return blockers
}

export interface TestWorkflowRow { id: string; projectId: string; isValid: boolean; isActive?: boolean; definition: unknown }

export interface TestToolDeps {
  loadWorkflow(workflowId: string, orgId: string): Promise<TestWorkflowRow | null>
  checkRate(key: string, limit: number): Promise<boolean>
  testNode(input: Parameters<typeof runNodeTest>[0]): Promise<NodeTestOutcome>
  start(p: { workflowId: string; projectId: string; userId: string; triggerData: Record<string, unknown>; definition: unknown }): Promise<string>
  getStatus(executionId: string): Promise<{ status: string; error: unknown } | null>
  loadSteps(executionId: string): Promise<ExecutionStepView[]>
  sleep(ms: number): Promise<void>
  listExecutions(p: { orgId: string; workflowId?: string; status?: string; limit: number }): Promise<Array<Record<string, unknown>>>
  audit(e: { orgId: string; userId: string; apiTokenId: string; workflowId: string; executionId: string }): Promise<void>
}

export const defaultTestToolDeps: TestToolDeps = {
  async loadWorkflow(workflowId, orgId) {
    const row = await verifyOrgAccess(TABLES.workflows, workflowId, orgId)
    return row ? { id: String(row.id), projectId: String(row.project_id), isValid: Boolean(row.is_valid), isActive: row.is_active === true, definition: row.definition } : null
  },
  async checkRate(key, limit) { return (await checkRateLimit(key, limit, 60_000)).allowed },
  testNode: runNodeTest,
  async start(p) {
    return startExecution({ workflowId: p.workflowId, projectId: p.projectId, userId: p.userId, triggeredBy: 'test', triggerData: p.triggerData, requireActive: false, workflowDefinition: p.definition as WorkflowDefinition })
  },
  async getStatus(executionId) {
    const { data } = await supabaseAdmin.from(TABLES.executions).select('status,error').eq('id', executionId).maybeSingle()
    return data ? { status: String(data.status), error: data.error } : null
  },
  loadSteps: id => loadExecutionSteps(id, true),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  async listExecutions({ orgId, workflowId, status, limit }) {
    const projectIds = await getOrgProjectIds(orgId)
    if (projectIds.length === 0) return []
    let query = supabaseAdmin.from(TABLES.executions).select('id,workflow_id,status,triggered_by,created_at,finished_at,duration_ms,error').in('project_id', projectIds).order('created_at', { ascending: false }).limit(limit)
    if (workflowId) query = query.eq('workflow_id', workflowId)
    if (status) query = query.eq('status', status)
    const { data, error } = await query
    if (error) throw new McpToolError('Failed to list runs')
    return data ?? []
  },
  async audit(e) {
    await writeAuditLog({ orgId: e.orgId, userId: e.userId, action: 'mcp.workflow_test_run', resourceType: 'workflow', resourceId: e.workflowId, metadata: { apiTokenId: e.apiTokenId, executionId: e.executionId } })
  },
}

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

const TestNodeArgs = z.object({
  workflowId: z.string().min(1).max(200),
  node: z.record(z.string(), z.unknown()),
  outputs: z.record(z.string(), z.unknown()).optional(),
  triggerData: z.record(z.string(), z.unknown()).optional(),
}).strict()
const TestWorkflowArgs = z.object({
  workflowId: z.string().min(1).max(200),
  input: z.record(z.string(), z.unknown()).default({}),
  waitSeconds: z.number().int().min(1).max(60).default(25),
}).strict()
const ListExecutionsArgs = z.object({
  workflowId: z.string().min(1).max(200).optional(),
  status: z.string().min(1).max(30).optional(),
  limit: z.number().int().min(1).max(50).default(20),
}).strict()
const STATUSES = ['pending', 'running', 'completed', 'failed', 'timeout', 'cancelled', 'waiting']

export function createTestTools(deps: TestToolDeps = defaultTestToolDeps): McpToolDefinition[] {
  const testNodeTool: McpToolDefinition = {
    name: 'test_node',
    title: 'Test one step',
    description: 'Run ONE step on stand-in data to see what it produces, before wiring it in. Nothing is saved and no run is recorded. Only steps with no outside effect work: transforms, conditions, formulas, code, routing, and HTTP GET requests without a saved account, plus read-only app actions. Everything else is refused with the reason. outputs maps an earlier step id to the output it would have produced, so {{nodeId.field}} templates resolve. If triggerData is empty and the workflow has a webhook trigger, the latest captured webhook payload is used only when the token also has executions:read; otherwise give triggerData.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        node: { type: 'object', description: 'The step as it appears in the definition: { id, type, data }.' },
        outputs: { type: 'object', description: 'Stand-in outputs of earlier steps, keyed by step id. Each value is an object.' },
        triggerData: { type: 'object', description: 'Stand-in data of the trigger, available as {{trigger.field}}.' },
      },
      required: ['workflowId', 'node'], additionalProperties: false,
    },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(TestNodeArgs, rawArgs)
      const never = args.node && typeof args.node === 'object' ? neverTestedReason(args.node as { type?: unknown; data?: Record<string, unknown> }) : null
      if (never) throw new McpToolError(never)
      const parsed = parseNodeTestRequest({ node: args.node, outputs: args.outputs, triggerData: args.triggerData })
      if (!parsed.ok) throw new McpToolError(parsed.reason)
      if (!(await deps.checkRate(`node-test:${ctx.userId}`, 30))) throw new McpToolError('Too many step tests. Wait a minute and try again.')
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      const outcome = await deps.testNode({
        workflow: { id: workflow.id, projectId: workflow.projectId, definition: workflow.definition }, orgId: ctx.orgId,
        node: parsed.value.node, outputs: parsed.value.outputs, triggerData: parsed.value.triggerData,
        // Captured webhook payloads are real production data: only tokens that can read executions may use them.
        useCapturedWebhook: (ctx.scopes ?? []).includes('executions:read'),
      })
      if (outcome.kind !== 'ok') throw new McpToolError(outcome.message)
      return { data: outcome.body }
    },
  }

  const testWorkflowTool: McpToolDefinition = {
    name: 'test_workflow',
    title: 'Test-run a draft',
    description: 'Run the whole workflow once with sample input and wait for the result, so you can check that it works before anyone switches it on. Works on a draft that is switched off. Returns the final status, every step in order with its input, output and error, and failedStep when something broke. A workflow with a step that writes to another app (sends a message or email, writes rows, creates tickets, pays) or that calls another workflow or tool is refused, with those steps named: test its other steps with test_node, or test a copy without them. If the run has not finished within waitSeconds, call get_execution with includeSteps.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        input: { type: 'object', description: 'Sample trigger data, available as {{trigger.field}}.' },
        waitSeconds: { type: 'integer', minimum: 1, maximum: 60, default: 25, description: 'How long to wait for the run to finish.' },
      },
      required: ['workflowId'], additionalProperties: false,
    },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(TestWorkflowArgs, rawArgs)
      if (Buffer.byteLength(JSON.stringify(args.input), 'utf8') > 200_000) throw new McpToolError('The sample input must be 200 KB or smaller')
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      if (workflow.isActive) throw new McpToolError('This workflow is switched on. Test runs only work on a draft that is switched off, so a person must switch it off first.')
      if (!workflow.isValid) throw new McpToolError('This workflow has validation problems. Fix them first (see validate_workflow), then test.')
      const definition = workflow.definition as { nodes?: TestableNode[] } | null
      const nodes = Array.isArray(definition?.nodes) ? definition!.nodes : []
      const blockers = stepsBlockingTestRun(nodes)
      if (blockers.length > 0) {
        throw new McpToolError(`A test run would really do this, so it is not allowed: ${blockers.map(b => `step "${b.nodeId}" (${b.type}): ${b.why}`).join(' | ')}. Test the other steps with test_node, or test a copy of the workflow without these steps.`)
      }
      if (!(await deps.checkRate(`workflow-test:${ctx.userId}`, 10))) throw new McpToolError('Too many test runs. Wait a minute and try again.')

      let executionId: string
      try {
        executionId = await deps.start({ workflowId: workflow.id, projectId: workflow.projectId, userId: ctx.userId, triggerData: args.input, definition: workflow.definition })
      } catch (error) {
        throw new McpToolError(sanitizeErrorMessage(error instanceof Error ? error.message : 'Could not start the test run'))
      }
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, workflowId: workflow.id, executionId }) } catch { /* the run has started */ }

      const startedWait = Date.now()
      let lastProgressAt = 0
      const deadline = startedWait + args.waitSeconds * 1000
      let status = 'running'
      let runError: unknown = null
      for (;;) {
        const current = await deps.getStatus(executionId)
        if (current) { status = current.status; runError = current.error }
        if (ctx.progress && !TERMINAL.has(status) && Date.now() - lastProgressAt >= 2000) {
          lastProgressAt = Date.now()
          const done = await deps.loadSteps(executionId).catch(() => [] as ExecutionStepView[])
          ctx.progress({ progress: Math.round((Date.now() - startedWait) / 1000), total: args.waitSeconds, message: `Run ${status}: ${done.length} step${done.length === 1 ? '' : 's'} so far${done.length ? `, latest ${String(done[done.length - 1]?.nodeId ?? '')}` : ''}` })
        }
        if (TERMINAL.has(status) || Date.now() >= deadline) break
        await deps.sleep(500)
      }
      const finished = TERMINAL.has(status)
      const steps = await deps.loadSteps(executionId).catch(() => [] as ExecutionStepView[])
      const failed = firstFailure(steps)
      return {
        data: {
          executionId, status, finished, steps, failedStep: failed,
          ...(finished && status !== 'completed' && !failed && runError ? { error: redactSensitive(runError) } : {}),
          ...(!finished ? { note: 'The run is still going. Call get_execution with includeSteps true to see how it ends.' } : {}),
        },
      }
    },
  }

  const listExecutionsTool: McpToolDefinition = {
    name: 'list_executions',
    title: 'List recent runs',
    description: 'List recent runs, newest first, optionally for one workflow or one status. Use it to find a run to look into with get_execution. Read only.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        status: { type: 'string', enum: STATUSES },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    requiredScopes: ['executions:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(ListExecutionsArgs, rawArgs)
      if (args.status && !STATUSES.includes(args.status)) throw new McpToolError(`Invalid status. Use one of: ${STATUSES.join(', ')}`)
      const rows = await deps.listExecutions({ orgId: ctx.orgId, workflowId: args.workflowId, status: args.status, limit: args.limit })
      return {
        data: {
          executions: rows.map(r => ({
            id: r.id, workflowId: r.workflow_id, status: r.status, triggeredBy: r.triggered_by, createdAt: r.created_at, finishedAt: r.finished_at, durationMs: r.duration_ms,
            ...(r.error ? { error: sanitizeErrorMessage(String((r.error as Record<string, unknown>)?.message ?? 'Failed')).slice(0, 300) } : {}),
          })),
        },
      }
    },
  }

  return [testNodeTool, testWorkflowTool, listExecutionsTool]
}

export const LAYLAFLOW_MCP_TEST_TOOLS: readonly McpToolDefinition[] = createTestTools()
