import crypto from 'node:crypto'
import { z } from 'zod'
import { createHandlers, ok, created, badRequest, forbidden, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const OfficeNodeSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
  type: z.enum(['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger', 'rss_trigger', 'ai_agent', 'ai_assistant', 'classifier', 'http_request', 'app_action', 'condition', 'decision', 'switch', 'loop', 'transform', 'filter', 'store', 'retrieve', 'approval', 'assignment', 'notification', 'email', 'output', 'report', 'external_api_response']),
  label: z.string().trim().min(1).max(120),
  config: z.record(z.string(), z.unknown()).default({}),
  position: z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict().default({ x: 0, y: 0 }),
}).strict()

const OfficeEdgeSchema = z.object({
  id: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/),
  source: z.string().min(1).max(80),
  target: z.string().min(1).max(80),
  sourcePort: z.string().max(80).optional(),
  targetPort: z.string().max(80).optional(),
}).strict()

const OfficeDefinitionSchema = z.object({
  nodes: z.array(OfficeNodeSchema).max(100),
  edges: z.array(OfficeEdgeSchema).max(300),
}).strict().superRefine((definition, context) => {
  const nodeIds = new Set<string>()
  for (const [index, node] of definition.nodes.entries()) {
    if (nodeIds.has(node.id)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['nodes', index, 'id'], message: 'Node IDs must be unique' })
    nodeIds.add(node.id)
  }
  const nodesById = new Map(definition.nodes.map(node => [node.id, node]))
  const edgeIds = new Set<string>()
  for (const [index, edge] of definition.edges.entries()) {
    if (edgeIds.has(edge.id)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index, 'id'], message: 'Connection IDs must be unique' })
    edgeIds.add(edge.id)
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index], message: 'Connections must reference existing nodes' })
    }
    if (edge.source === edge.target) context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index], message: 'A node cannot connect to itself' })
    const sourceNode = nodesById.get(edge.source)
    if (sourceNode) {
      const cases = Array.isArray(sourceNode.config.cases) ? sourceNode.config.cases : []
      const rules = Array.isArray(sourceNode.config.rules) ? sourceNode.config.rules : []
      const allowedPorts = sourceNode.type === 'condition' || sourceNode.type === 'decision'
        ? ['true', 'false']
        : sourceNode.type === 'switch'
          ? [...cases.slice(0, 20).map((_item, caseIndex) => `case_${caseIndex + 1}`), 'default']
          : sourceNode.type === 'classifier'
            ? [...rules.slice(0, 20).map((_item, ruleIndex) => `case_${ruleIndex + 1}`), 'default']
            : ['output']
      const sourcePort = edge.sourcePort || 'output'
      if (!allowedPorts.includes(sourcePort)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index, 'sourcePort'], message: 'Connection uses an output port that does not exist on its source node' })
      }
    }
    if (edge.targetPort && edge.targetPort !== 'input') {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index, 'targetPort'], message: 'Connection target must use the input port' })
    }
  }
})

const CreateOfficeWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  definition: OfficeDefinitionSchema.default({ nodes: [], edges: [] }),
}).strict()

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const rawLimit = Number(url.searchParams.get('limit') ?? 50)
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) return badRequest('limit must be an integer between 1 and 100')
    const { data, error } = await supabaseAdmin
      .from('virtual_office_workflows')
      .select('id, name, description, definition, version, status, created_by, updated_by, created_at, updated_at')
      .eq('org_id', ctx.orgId)
      .order('updated_at', { ascending: false })
      .limit(rawLimit)
    if (error) {
      log.error({ error }, 'Failed to list Virtual Office workflows')
      return serverError('Failed to load office workflows')
    }
    return ok({ items: data ?? [], limit: rawLimit })
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Office workflow changes require an interactive user session')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only office administrators can create office workflows')

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 256 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = CreateOfficeWorkflowSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? 'Invalid office workflow')

    const id = `ofw-${crypto.randomUUID()}`
    const { data, error } = await supabaseAdmin
      .from('virtual_office_workflows')
      .insert({
        id,
        org_id: ctx.orgId,
        name: parsed.data.name,
        description: parsed.data.description,
        definition: parsed.data.definition,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select('id, name, description, definition, version, status, created_at, updated_at')
      .single()

    if (error || !data) {
      log.error({ error, workflowId: id }, 'Failed to create Virtual Office workflow')
      return serverError('Failed to create office workflow')
    }
    return created(data)
  },
})

export const { GET, POST } = handlers
