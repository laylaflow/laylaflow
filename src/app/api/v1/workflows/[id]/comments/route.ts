import { createHandlers, ok, badRequest, notFound } from '@/lib/api-handler'
import { getComments, getComment, createComment } from '@/services/node-comments-service'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'

/**
 * GET  /api/v1/workflows/[id]/comments — list comments (filter by nodeId, status)
 * POST /api/v1/workflows/[id]/comments — create a comment
 *
 * Strictly additive: new routes. No existing route is modified.
 */

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const workflowId = params.id

    // Verify org access.
    const { data: workflow } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('project_id')
      .eq('id', workflowId)
      .maybeSingle()

    if (!workflow) return notFound('Workflow not found')

    const { data: project } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', workflow.project_id)
      .maybeSingle()

    if (!project || project.org_id !== ctx.orgId) {
      return notFound('Workflow not found')
    }

    const url = new URL(req.url)
    const nodeId = url.searchParams.get('nodeId') ?? undefined
    const status = (url.searchParams.get('status') as 'open' | 'resolved' | 'all') ?? 'all'

    const comments = await getComments(workflowId, { nodeId, status })
    log.info({ workflowId, count: comments.length }, 'Fetched node comments')
    return ok({ comments })
  },

  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const workflowId = params.id

    let body: Record<string, unknown>
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }

    const nodeId = typeof body.nodeId === 'string' ? body.nodeId : ''
    const commentBody = typeof body.body === 'string' ? body.body : ''
    const parentId = typeof body.parentId === 'string' ? body.parentId : null

    if (!nodeId || !commentBody) {
      return badRequest('nodeId and body are required')
    }
    if (commentBody.length > 2000) {
      return badRequest('Comment body must be 2000 characters or fewer')
    }

    // Verify org access.
    const { data: workflow } = await supabaseAdmin
      .from(TABLES.workflows)
      .select('project_id')
      .eq('id', workflowId)
      .maybeSingle()

    if (!workflow) return notFound('Workflow not found')

    const { data: project } = await supabaseAdmin
      .from(TABLES.projects)
      .select('org_id')
      .eq('id', workflow.project_id)
      .maybeSingle()

    if (!project || project.org_id !== ctx.orgId) {
      return notFound('Workflow not found')
    }

    // A reply must attach to a comment of THIS workflow, never to another workflow's or tenant's.
    if (parentId && !(await getComment(workflowId, parentId))) {
      return badRequest('Parent comment not found on this workflow')
    }

    // Fetch the user's display name.
    const { data: profile } = await supabaseAdmin
      .from(TABLES.profiles)
      .select('display_name, email')
      .eq('id', ctx.userId)
      .maybeSingle()

    const comment = await createComment({
      workflowId,
      nodeId,
      authorId: ctx.userId,
      authorName: profile?.display_name || profile?.email || 'Unknown',
      body: commentBody,
      parentId,
    })

    if (!comment) {
      return badRequest('Could not create comment')
    }

    log.info({ workflowId, nodeId, commentId: comment.id }, 'Created node comment')
    return ok({ comment })
  },
})

export const { GET, POST } = handlers
