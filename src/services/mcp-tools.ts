import { z } from 'zod'
import { getOrgProjectIds, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import { McpToolError, type McpToolDefinition } from './mcp-protocol'
import { decodeSensitiveField } from './data-encryption'
import { runWorkflowTool } from './mcp-run-tool'
import { cancelExecutionTool, getRunRequestTool, retryExecutionTool } from './mcp-run-control-tools'
import { LAYLAFLOW_MCP_BUILD_READ_TOOLS } from './mcp-build-tools'
import { LAYLAFLOW_MCP_BUILD_WRITE_TOOLS } from './mcp-build-write-tools'
import { LAYLAFLOW_MCP_INSPECT_TOOLS } from './mcp-inspect-tools'
import { firstFailure, loadExecutionSteps } from './execution-steps'
import { LAYLAFLOW_MCP_GIT_TOOLS } from './mcp-git-tools'
import { LAYLAFLOW_MCP_PLATFORM_TOOLS } from './mcp-platform-tools'
import { LAYLAFLOW_MCP_TEST_TOOLS } from './mcp-test-tools'
import { LAYLAFLOW_MCP_USAGE_TOOLS } from './mcp-usage-tools'

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path.join('.') || 'arguments'
    throw new McpToolError(`Invalid ${field}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

const ListWorkflowsArgs = z.object({
  limit: z.number().int().min(1).max(50).default(20),
  search: z.string().max(100).optional(),
  projectId: z.string().min(1).max(200).optional(),
}).strict()

const GetExecutionArgs = z.object({
  executionId: z.string().min(1).max(200),
  includeContext: z.boolean().default(false),
  includeSteps: z.boolean().default(false),
}).strict()

export const listWorkflowsTool: McpToolDefinition = {
  name: 'list_workflows',
  title: 'List workflows',
  description: 'List workflows in the organization, newest first. Returns id, name, description, project, version and state.',
  inputSchema: {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'Maximum workflows to return.' },
      search: { type: 'string', maxLength: 100, description: 'Optional text to match in the workflow name.' },
      projectId: { type: 'string', description: 'Optional project id to restrict the list.' },
    },
    additionalProperties: false,
  },
  requiredScopes: ['workflows:read'],
  async run(rawArgs, ctx) {
    const args = parseArgs(ListWorkflowsArgs, rawArgs)
    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) return { data: { workflows: [] } }
    if (args.projectId && !projectIds.includes(args.projectId)) throw new McpToolError('Project not found in this organization')

    let query = supabaseAdmin
      .from(TABLES.workflows)
      .select('id,name,description,project_id,version,is_active,is_valid,last_execution_at,updated_at')
      .in('project_id', args.projectId ? [args.projectId] : projectIds)
      .order('updated_at', { ascending: false })
      .limit(args.limit)
    if (args.search) query = query.ilike('name', `%${args.search.replace(/[%_\\]/g, '')}%`)

    const { data, error } = await query
    if (error) throw new McpToolError('Failed to list workflows')
    return { data: { workflows: data ?? [] } }
  },
}

export const getExecutionTool: McpToolDefinition = {
  name: 'get_execution',
  title: 'Get execution',
  description: 'Get the status and timing of one workflow execution. Sensitive values are redacted. Pass includeSteps true to also get every step in order with its input, output and error, plus failedStep, the first step that failed: use it to find out why a run failed. Context is omitted unless includeContext is true.',
  inputSchema: {
    type: 'object',
    properties: {
      executionId: { type: 'string', description: 'The execution id.' },
      includeContext: { type: 'boolean', default: false, description: 'Include the redacted execution context.' },
      includeSteps: { type: 'boolean', default: false, description: 'Include each step with its input, output and error (long values are shortened).' },
    },
    required: ['executionId'],
    additionalProperties: false,
  },
  requiredScopes: ['executions:read'],
  async run(rawArgs, ctx) {
    const args = parseArgs(GetExecutionArgs, rawArgs)
    const resource = await verifyOrgAccess(TABLES.executions, args.executionId, ctx.orgId)
    if (!resource) throw new McpToolError('Execution not found')
    const steps = args.includeSteps ? await loadExecutionSteps(String(resource.id), true).catch(() => { throw new McpToolError('Failed to load the steps of this run') }) : null
    return {
      data: {
        id: resource.id,
        workflow_id: resource.workflow_id,
        project_id: resource.project_id,
        workflow_version: resource.workflow_version,
        status: resource.status,
        triggered_by: resource.triggered_by,
        current_node_id: resource.current_node_id,
        error: redactSensitive(decodeSensitiveField('executions', 'error', resource.error)),
        created_at: resource.created_at,
        started_at: resource.started_at,
        finished_at: resource.finished_at,
        duration_ms: resource.duration_ms,
        ...(steps ? { steps, failedStep: firstFailure(steps) } : {}),
        ...(args.includeContext ? { context: redactSensitive(decodeSensitiveField('executions', 'context', resource.context)) } : {}),
      },
    }
  },
}

export const LAYLAFLOW_MCP_TOOLS: readonly McpToolDefinition[] = [listWorkflowsTool, getExecutionTool, runWorkflowTool, getRunRequestTool, cancelExecutionTool, retryExecutionTool, ...LAYLAFLOW_MCP_BUILD_READ_TOOLS, ...LAYLAFLOW_MCP_BUILD_WRITE_TOOLS, ...LAYLAFLOW_MCP_INSPECT_TOOLS, ...LAYLAFLOW_MCP_TEST_TOOLS, ...LAYLAFLOW_MCP_PLATFORM_TOOLS, ...LAYLAFLOW_MCP_USAGE_TOOLS, ...LAYLAFLOW_MCP_GIT_TOOLS]
