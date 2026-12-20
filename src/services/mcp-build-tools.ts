import { z } from 'zod'
import { getOrgProjectIds } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NODE_CATEGORIES } from '@/lib/node-config'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import type { WorkflowDefinition } from '@/lib/types'
import { list as listIntegrations, loadIntegrationManifest } from '@/services/connector-sdk'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { buildDraftReview } from '@/services/ai/draft-review'
import { classifyNodeSideEffect } from '@/services/workflow-side-effects'
import { list as listNodeExecutors } from '@/services/node-executor-registry'
import { McpToolError, type McpToolDefinition } from './mcp-protocol'

/**
 * MCP tools that let an assistant learn what it can build and check a workflow it has written.
 * Everything here is read only: nothing is saved, run or sent. Slice 2 adds the tools that save
 * and publish. Credentials are listed by name only; secrets never leave the vault.
 */

const MAX_NODES = 100
const MAX_EDGES = 200

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

/** Node types a workflow may contain: every registered executor plus the engine-handled ones. */
export function buildableNodeTypes(): Set<string> {
  return new Set([...listNodeExecutors().map(executor => executor.type), 'manual_trigger', 'human_approval', 'sub_workflow'])
}

/**
 * Parse a definition an assistant wrote and refuse anything the engine cannot run: a wrong shape,
 * too many nodes or edges, or node types that have no executor. Shared by the read tools and the
 * tools that save, so both apply exactly the same limits.
 */
export function parseBuildableDefinition(raw: unknown): WorkflowDefinition {
  const parsed = WorkflowDefinitionSchema.safeParse(raw)
  if (!parsed.success) {
    const problems = parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.') || 'definition'}: ${issue.message}`)
    throw new McpToolError(`The definition does not match the workflow shape. ${problems.join('; ')}`)
  }
  const definition = parsed.data as WorkflowDefinition
  if (definition.nodes.length < 1 || definition.nodes.length > MAX_NODES || definition.edges.length > MAX_EDGES) {
    throw new McpToolError(`A workflow has 1 to ${MAX_NODES} nodes and at most ${MAX_EDGES} edges`)
  }
  const buildable = buildableNodeTypes()
  const unsupported = [...new Set(definition.nodes.map(node => node.type).filter(type => !buildable.has(type)))]
  if (unsupported.length) throw new McpToolError(`Unsupported node types: ${unsupported.slice(0, 10).join(', ')}`)
  return definition
}

/** The shape of a workflow, written once so an assistant does not have to guess it. */
export const WORKFLOW_SHAPE_GUIDE = {
  definition: '{ "nodes": [{ "id": "node-1", "type": "<node type>", "position": { "x": 0, "y": 0 }, "data": { ...settings } }], "edges": [{ "id": "edge-1", "source": "node-1", "target": "node-2" }], "variables": [] }',
  rules: [
    'Every workflow starts with one trigger node, and every other node must be connected by an edge.',
    'Use a unique short id for every node and every edge, and avoid cycles.',
    'Data from an earlier step is read with {{ nodeId.field }}, for example {{ webhook.trigger }}.',
    'A condition node needs every outgoing edge to set sourceHandle to exactly "true" or "false".',
    'Put a human_approval node before anything that sends, posts or changes data in another app.',
    'Never invent credential ids. Call list_credentials and use an id it returns, or leave credentialId empty and tell the person to connect the account in LaylaFlow.',
  ],
} as const

const DescribeArgs = z.object({
  section: z.enum(['nodes', 'integrations']).default('nodes'),
  integration: z.string().min(1).max(100).optional(),
}).strict()

export const describeBuildingBlocksTool: McpToolDefinition = {
  name: 'describe_building_blocks',
  title: 'Describe building blocks',
  description: 'Learn what a workflow can be built from. section "nodes" lists the node types with their default settings and whether each has side effects. section "integrations" lists the connected apps, and passing integration returns that app\'s operations and triggers with their inputs. Also returns the workflow shape and the rules for building one. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      section: { type: 'string', enum: ['nodes', 'integrations'], default: 'nodes' },
      integration: { type: 'string', description: 'An integration key such as slack. Only used with section "integrations".' },
    },
    additionalProperties: false,
  },
  requiredScopes: ['workflows:read'],
  async run(rawArgs) {
    const args = parseArgs(DescribeArgs, rawArgs)
    if (args.section === 'integrations') {
      if (args.integration) {
        const manifest = loadIntegrationManifest(args.integration)
        if (!manifest) throw new McpToolError('Integration not found')
        return {
          data: {
            key: manifest.key,
            name: manifest.name,
            description: manifest.description,
            authTypes: manifest.authTypes,
            operations: manifest.operations.map(op => ({ key: op.key, name: op.name, description: op.description, runtimeAvailable: op.runtimeAvailable !== false, inputs: op.inputs, outputs: op.outputs })),
            triggers: manifest.triggers.map(t => ({ key: t.key, name: t.name, description: t.description, outputs: t.outputs })),
            usage: 'Use an integration_action node with data { "integration": "<key>", "operation": "<operation key>", "credentialId": "<id from list_credentials>", "input": { ... } }.',
          },
        }
      }
      return {
        data: {
          integrations: listIntegrations().map(m => ({ key: m.key, name: m.name, category: m.category, authTypes: m.authTypes, isPremium: m.isPremium, operations: m.operations.length, triggers: m.triggers.length })),
          next: 'Call again with an integration key to see its operations and inputs.',
        },
      }
    }

    const buildable = buildableNodeTypes()
    const nodes = NODE_CATEGORIES.flatMap(category => category.nodeTypes
      .filter(node => !node.hidden && buildable.has(node.type))
      .map(node => {
        const effect = classifyNodeSideEffect({ id: 'sample', type: node.type, data: node.defaultData })
        return {
          type: node.type,
          label: node.label,
          category: category.label,
          description: node.description,
          defaultData: node.defaultData,
          outputs: node.outputs ?? [],
          sideEffect: { effect: effect.effect, needsApprovalBefore: effect.requiresApproval, movesMoney: effect.financial, summary: effect.summary },
        }
      }))
    return { data: { nodes, shape: WORKFLOW_SHAPE_GUIDE } }
  },
}

const ListTemplatesArgs = z.object({
  search: z.string().max(100).optional(),
  category: z.string().max(60).optional(),
  limit: z.number().int().min(1).max(50).default(25),
}).strict()

const GetTemplateArgs = z.object({ id: z.string().min(1).max(200) }).strict()

export const listTemplatesTool: McpToolDefinition = {
  name: 'list_templates',
  title: 'List starter templates',
  description: 'List the free starter workflows. They are good examples of a working structure, including where the human approval step goes. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      search: { type: 'string', maxLength: 100, description: 'Text to match in the name or description.' },
      category: { type: 'string', maxLength: 60 },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
    },
    additionalProperties: false,
  },
  requiredScopes: ['workflows:read'],
  async run(rawArgs) {
    const args = parseArgs(ListTemplatesArgs, rawArgs)
    const needle = args.search?.toLowerCase()
    const templates = STARTER_TEMPLATES
      .filter(t => !args.category || t.category.toLowerCase() === args.category.toLowerCase())
      .filter(t => !needle || t.name.toLowerCase().includes(needle) || t.description.toLowerCase().includes(needle))
      .slice(0, args.limit)
      .map(t => ({ id: t.id, name: t.name, description: t.description, category: t.category, nodeTypes: [...new Set(t.definition.nodes.map(node => node.type))] }))
    return { data: { templates } }
  },
}

export const getTemplateTool: McpToolDefinition = {
  name: 'get_template',
  title: 'Get a starter template',
  description: 'Get one starter template: its full workflow definition and a sample input. Use it as a starting point and change what the person needs. Read only.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'A template id from list_templates.' } },
    required: ['id'],
    additionalProperties: false,
  },
  requiredScopes: ['workflows:read'],
  async run(rawArgs) {
    const args = parseArgs(GetTemplateArgs, rawArgs)
    const template = STARTER_TEMPLATES.find(t => t.id === args.id)
    if (!template) throw new McpToolError('Template not found')
    return { data: { id: template.id, name: template.name, description: template.description, category: template.category, sampleInput: template.sampleInput, definition: template.definition } }
  },
}

const ListCredentialsArgs = z.object({
  projectId: z.string().min(1).max(200).optional(),
  integration: z.string().min(1).max(100).optional(),
  limit: z.number().int().min(1).max(100).default(50),
}).strict()

export const listCredentialsTool: McpToolDefinition = {
  name: 'list_credentials',
  title: 'List connected accounts',
  description: 'List the connected accounts (credentials) a workflow can use, by id, name and app. Secret values are never returned. A person connects new accounts inside LaylaFlow. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: 'Only accounts of this project.' },
      integration: { type: 'string', description: 'Only accounts for this app key, such as slack.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    },
    additionalProperties: false,
  },
  requiredScopes: ['credentials:read'],
  async run(rawArgs, ctx) {
    const args = parseArgs(ListCredentialsArgs, rawArgs)
    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) return { data: { credentials: [] } }
    if (args.projectId && !projectIds.includes(args.projectId)) throw new McpToolError('Project not found in this organization')
    let query = supabaseAdmin
      .from(TABLES.credentials)
      .select('id,project_id,integration_id,name,auth_type,is_valid,last_tested_at')
      .in('project_id', args.projectId ? [args.projectId] : projectIds)
      .order('name', { ascending: true })
      .limit(args.limit)
    if (args.integration) query = query.eq('integration_id', args.integration)
    const { data, error } = await query
    if (error) throw new McpToolError('Failed to list credentials')
    return { data: { credentials: data ?? [] } }
  },
}

const ValidateArgs = z.object({
  projectId: z.string().min(1).max(200),
  workflowId: z.string().min(1).max(200).optional(),
  definition: z.record(z.string(), z.unknown()),
}).strict()

export const validateWorkflowTool: McpToolDefinition = {
  name: 'validate_workflow',
  title: 'Validate a workflow',
  description: 'Check a workflow definition without saving it. Returns structural errors, the steps that act on the outside world, missing accounts or settings, and what publishing will need from a person. Fix every error before saving. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: 'The project the workflow belongs to.' },
      workflowId: { type: 'string', description: 'Optional id when checking an existing workflow.' },
      definition: { type: 'object', description: 'The workflow definition: nodes, edges and variables.' },
    },
    required: ['projectId', 'definition'],
    additionalProperties: false,
  },
  requiredScopes: ['workflows:read'],
  async run(rawArgs, ctx) {
    const args = parseArgs(ValidateArgs, rawArgs)
    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (!projectIds.includes(args.projectId)) throw new McpToolError('Project not found in this organization')

    const definition = parseBuildableDefinition(args.definition)

    const [credentials, connectors, workflows] = await Promise.all([
      supabaseAdmin.from(TABLES.credentials).select('id,integration_id,name,auth_type,is_valid').eq('project_id', args.projectId),
      supabaseAdmin.from(TABLES.custom_connectors).select('id,name,base_url,auth_type,status,operations').eq('org_id', ctx.orgId),
      supabaseAdmin.from(TABLES.workflows).select('id,name,is_active,is_valid').eq('project_id', args.projectId),
    ])
    if (credentials.error || connectors.error || workflows.error) throw new McpToolError('Failed to load the evidence needed to check this workflow')

    const dag = validateWorkflowDAG(definition)
    const review = buildDraftReview(definition, {
      credentials: credentials.data || [],
      customConnectors: connectors.data || [],
      workflows: workflows.data || [],
      excludeWorkflowId: args.workflowId,
      localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
    })
    const needs = review.publishRequirements
    return {
      data: {
        valid: dag.isValid,
        errors: dag.errors,
        warnings: dag.warnings,
        externalWrites: review.externalWrites,
        externalReads: review.externalReads,
        dataEgress: review.dataEgress,
        missingCredentials: review.missingCredentials,
        missingConfiguration: review.missingConfiguration,
        publishNeeds: {
          personMustConfirmWrites: needs.requiresExplicitConfirmation ? needs.unapprovedWrites : [],
          personMustProveMoneyMovement: needs.requiresMfaStepUp ? needs.mfaStepUpWrites : [],
        },
      },
    }
  },
}

export const LAYLAFLOW_MCP_BUILD_READ_TOOLS: readonly McpToolDefinition[] = [
  describeBuildingBlocksTool,
  listTemplatesTool,
  getTemplateTool,
  listCredentialsTool,
  validateWorkflowTool,
]
