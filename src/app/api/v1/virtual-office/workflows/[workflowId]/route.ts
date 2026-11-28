import { z } from 'zod'
import { createHandlers, ok, badRequest, forbidden, notFound, serverError } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const DefinitionSchema = z.object({
  nodes: z.array(z.object({
    id: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
    type: z.enum(['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger', 'rss_trigger', 'ai_agent', 'ai_assistant', 'classifier', 'http_request', 'app_action', 'condition', 'decision', 'switch', 'loop', 'transform', 'filter', 'store', 'retrieve', 'approval', 'assignment', 'notification', 'email', 'output', 'report', 'external_api_response']),
    label: z.string().trim().min(1).max(120),
    config: z.record(z.string(), z.unknown()).default({}),
    position: z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict().default({ x: 0, y: 0 }),
  }).strict()).max(100),
  edges: z.array(z.object({
    id: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/),
    source: z.string().min(1).max(80),
    target: z.string().min(1).max(80),
    sourcePort: z.string().max(80).optional(),
    targetPort: z.string().max(80).optional(),
  }).strict()).max(300),
}).strict().superRefine((definition, context) => {
  const nodes = new Set<string>()
  definition.nodes.forEach((node, index) => {
    if (nodes.has(node.id)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['nodes', index, 'id'], message: 'Node IDs must be unique' })
    nodes.add(node.id)
  })
  const nodesById = new Map(definition.nodes.map(node => [node.id, node]))
  const edges = new Set<string>()
  definition.edges.forEach((edge, index) => {
    if (edges.has(edge.id)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index, 'id'], message: 'Connection IDs must be unique' })
    edges.add(edge.id)
    if (!nodes.has(edge.source) || !nodes.has(edge.target) || edge.source === edge.target) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['edges', index], message: 'Connection endpoints must reference two different existing nodes' })
    }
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
  })
})

const UpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  definition: DefinitionSchema,
}).strict()

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Office workflow changes require an interactive user session')
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only office administrators can edit office workflows')
    let body: unknown
    try { body = await readBoundedRequestJson(req, 256 * 1024) }
    catch { return badRequest('Invalid or oversized JSON body') }
    const parsed = UpdateSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? 'Invalid office workflow update')

    const { expectedVersion, name, description, definition } = parsed.data
    const { data, error } = await supabaseAdmin
      .from('virtual_office_workflows')
      .update({ name, description, definition, version: expectedVersion + 1, status: 'draft', updated_by: ctx.userId })
      .eq('id', params.workflowId)
      .eq('org_id', ctx.orgId)
      .eq('version', expectedVersion)
      .select('id, name, description, definition, version, status, updated_at')
      .maybeSingle()

    if (error) {
      log.error({ error, workflowId: params.workflowId }, 'Failed to update Virtual Office workflow')
      return serverError('Failed to update office workflow')
    }
    if (!data) {
      const { data: existing, error: lookupError } = await supabaseAdmin
        .from('virtual_office_workflows').select('id').eq('id', params.workflowId).eq('org_id', ctx.orgId).maybeSingle()
      if (lookupError) {
        log.error({ error: lookupError, workflowId: params.workflowId }, 'Failed to resolve office workflow update conflict')
        return serverError('Failed to update office workflow')
      }
      if (!existing) return notFound('Office workflow not found')
      return badRequest('Office workflow changed in another session. Reload before saving.')
    }
    return ok(data)
  },
})

export const { PATCH } = handlers
