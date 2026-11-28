import { z } from 'zod'
import { createHandlers, badRequest, created, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { WorkflowEdgeSchema, WorkflowNodeSchema } from '@/lib/validations'
import { MAX_SNIPPET_DESCRIPTION, MAX_SNIPPET_EDGES, MAX_SNIPPET_NAME, MAX_SNIPPET_NODES, computeSnippetNodeTypes, sanitizeSnippetNodes } from '@/lib/snippets'
import type { WorkflowNode } from '@/lib/types'

const CreateSnippetSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(MAX_SNIPPET_NAME),
  description: z.string().trim().max(MAX_SNIPPET_DESCRIPTION).default(''),
  nodes: z.array(WorkflowNodeSchema).min(1, 'Select at least one step').max(MAX_SNIPPET_NODES, `A snippet can hold up to ${MAX_SNIPPET_NODES} steps`),
  edges: z.array(WorkflowEdgeSchema).max(MAX_SNIPPET_EDGES).default([]),
})

const handlers = createHandlers({
  async GET(_req, ctx) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .select('id,name,description,node_count,created_by,created_at,content_version,node_types,updated_at')
      .eq('org_id', ctx.orgId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) return serverError('Failed to load snippets')
    return ok(data ?? [])
  },

  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    try {
      const limit = await checkRateLimit(`snippet-create:${ctx.userId}`, 20, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      // Fail closed — snippet creation validates node data against AI nodes.
      return serviceUnavailable('Snippet rate limiter unavailable')
    }

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = CreateSnippetSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid snippet')
    const { name, description } = parsed.data
    const nodes = sanitizeSnippetNodes(parsed.data.nodes as WorkflowNode[])
    const ids = new Set(nodes.map(node => node.id))
    if (ids.size !== nodes.length) return badRequest('Step ids must be unique')
    // Only connections between the saved steps belong to the snippet.
    const edges = (parsed.data.edges as Array<{ source: string; target: string }>).filter(edge => ids.has(edge.source) && ids.has(edge.target))

    const { data, error } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .insert({ org_id: ctx.orgId, created_by: ctx.userId, name, description, nodes, edges, node_count: nodes.length, content_version: 1, node_types: computeSnippetNodeTypes(nodes) })
      .select('id,name,description,node_count,created_by,created_at,content_version,node_types,updated_at')
      .single()
    if (error) {
      if ((error as { code?: string }).code === '23505') return badRequest('A snippet with that name already exists')
      return serverError('Failed to save snippet')
    }
    return created(data)
  },
})

export const { GET, POST } = handlers
