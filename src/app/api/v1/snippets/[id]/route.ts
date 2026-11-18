import { z } from 'zod'
import { createHandlers, badRequest, forbidden, notFound, ok, rateLimited, requireOrgRole, serverError, serviceUnavailable } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkRateLimit } from '@/services/rate-limiter'
import { WorkflowEdgeSchema, WorkflowNodeSchema } from '@/lib/validations'
import { MAX_SNIPPET_DESCRIPTION, MAX_SNIPPET_EDGES, MAX_SNIPPET_NAME, MAX_SNIPPET_NODES, computeSnippetNodeTypes, sanitizeSnippetNodes } from '@/lib/snippets'
import type { WorkflowNode } from '@/lib/types'

const SUMMARY_COLUMNS = 'id,name,description,node_count,created_by,created_at,content_version,node_types,updated_at'

/**
 * A content replacement sends nodes and edges together (omitting edges would
 * silently drop every connection), so the pair is required as one unit.
 * Name/description alone are metadata edits and never bump the version.
 */
const UpdateSnippetSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(MAX_SNIPPET_NAME).optional(),
  description: z.string().trim().max(MAX_SNIPPET_DESCRIPTION).optional(),
  nodes: z.array(WorkflowNodeSchema).min(1, 'Select at least one step').max(MAX_SNIPPET_NODES, `A snippet can hold up to ${MAX_SNIPPET_NODES} steps`).optional(),
  edges: z.array(WorkflowEdgeSchema).max(MAX_SNIPPET_EDGES).optional(),
}).refine(data => (data.nodes === undefined) === (data.edges === undefined), { message: 'Send nodes and edges together so the snippet stays consistent' })

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .select(`${SUMMARY_COLUMNS},nodes,edges`)
      .eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to load snippet')
    if (!data) return notFound('Snippet not found')
    return ok(data)
  },

  /**
   * Versioned update on the immutable-with-revision contract: content_version
   * is both the revision count and the optimistic-concurrency token, so the
   * write only lands on the revision the caller read and two concurrent
   * updates cannot silently overwrite each other or skip a version.
   */
  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    try {
      const limit = await checkRateLimit(`snippet-update:${ctx.userId}`, 20, 60_000)
      if (!limit.allowed) return rateLimited(Math.ceil((limit.resetAt - Date.now()) / 1000))
    } catch {
      // Fail closed — an update rewrites shared organization content.
      return serviceUnavailable('Snippet rate limiter unavailable')
    }

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const parsed = UpdateSnippetSchema.safeParse(body)
    if (!parsed.success) return badRequest(parsed.error.issues[0]?.message || 'Invalid snippet update')

    const { data: snippet, error: readError } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .select('id,created_by,content_version').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (readError) return serverError('Failed to load snippet')
    if (!snippet) return notFound('Snippet not found')
    // Replacing shared content is held to the same rule as deleting: the author, or an owner or admin.
    if (String(snippet.created_by) !== ctx.userId && ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only the author or an admin can update this snippet')

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (parsed.data.name !== undefined) patch.name = parsed.data.name
    if (parsed.data.description !== undefined) patch.description = parsed.data.description
    if (parsed.data.nodes !== undefined) {
      // A content replacement re-scrubs the payload and bumps the revision; metadata-only edits do not.
      const nodes = sanitizeSnippetNodes(parsed.data.nodes as WorkflowNode[])
      const ids = new Set(nodes.map(node => node.id))
      if (ids.size !== nodes.length) return badRequest('Step ids must be unique')
      // Only connections between the saved steps belong to the snippet.
      const edges = (parsed.data.edges as Array<{ source: string; target: string }>).filter(edge => ids.has(edge.source) && ids.has(edge.target))
      patch.nodes = nodes
      patch.edges = edges
      patch.node_count = nodes.length
      patch.node_types = computeSnippetNodeTypes(nodes)
      patch.content_version = snippet.content_version + 1
    }

    const { data, error } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .update(patch)
      .eq('id', params.id)
      .eq('org_id', ctx.orgId)
      .eq('content_version', snippet.content_version)
      .select(SUMMARY_COLUMNS)
      .single()
    if (error) {
      if ((error as { code?: string }).code === '23505') return badRequest('A snippet with that name already exists')
      // The id filter matches at most one row, so this code means the fenced revision no longer exists.
      if ((error as { code?: string }).code === 'PGRST116') return badRequest('The snippet changed while saving; reload the snippets panel and try again')
      return serverError('Failed to update snippet')
    }
    return ok(data)
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const { data: snippet, error: readError } = await supabaseAdmin.from(TABLES.workflow_snippets)
      .select('id,created_by').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (readError) return serverError('Failed to load snippet')
    if (!snippet) return notFound('Snippet not found')
    // The author, or an owner or admin, may remove a shared snippet.
    if (String(snippet.created_by) !== ctx.userId && ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only the author or an admin can delete this snippet')
    const { error } = await supabaseAdmin.from(TABLES.workflow_snippets).delete().eq('id', params.id).eq('org_id', ctx.orgId)
    if (error) return serverError('Failed to delete snippet')
    return ok({ deleted: true })
  },
})

export const { GET, PATCH, DELETE } = handlers
