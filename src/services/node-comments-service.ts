/**
 * Node comments service — CRUD for per-node comments on the canvas.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Comments are scoped to a workflow + node_id pair. Supports
 * threading (parent_id) and resolved status (open/resolved).
 */

import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

const TABLE = 'node_comments'

export interface NodeComment {
  id: string
  workflowId: string
  nodeId: string
  authorId: string | null
  authorName: string
  body: string
  parentId: string | null
  status: 'open' | 'resolved'
  createdAt: string
  updatedAt: string
}

/** Fetch all comments for a workflow, optionally filtered by node or status. */
export async function getComments(
  workflowId: string,
  options?: { nodeId?: string; status?: 'open' | 'resolved' | 'all' },
): Promise<NodeComment[]> {
  let query = supabaseAdmin
    .from(TABLE)
    .select('*')
    .eq('workflow_id', workflowId)
    .order('created_at', { ascending: true })

  if (options?.nodeId) {
    query = query.eq('node_id', options.nodeId)
  }
  if (options?.status && options.status !== 'all') {
    query = query.eq('status', options.status)
  }

  const { data, error } = await query
  if (error || !data) return []

  return data.map(rowToComment)
}

/** Fetch one comment of a workflow (scoped: a comment id from another workflow returns null). */
export async function getComment(workflowId: string, commentId: string): Promise<NodeComment | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .select('*')
    .eq('id', commentId)
    .eq('workflow_id', workflowId)
    .maybeSingle()
  if (error || !data) return null
  return rowToComment(data)
}

/** Create a new comment on a node. */
export async function createComment(params: {
  workflowId: string
  nodeId: string
  authorId: string
  authorName: string
  body: string
  parentId?: string | null
}): Promise<NodeComment | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .insert({
      workflow_id: params.workflowId,
      node_id: params.nodeId,
      author_id: params.authorId,
      author_name: params.authorName,
      body: params.body,
      parent_id: params.parentId ?? null,
      status: 'open',
    })
    .select('*')
    .single()

  if (error || !data) {
    logger.error({ error }, 'Node comments: could not create comment')
    return null
  }

  return rowToComment(data)
}

/**
 * Update a comment's body (edit) or status (resolve/reopen).
 *
 * `workflowId` is REQUIRED: every mutation is scoped to the comment's owning
 * workflow so a caller cannot touch another workflow's (and therefore another
 * organization's) comment by id alone. Returns whether a row actually changed
 * — an update that matched zero rows (missing id or foreign workflow) is a
 * failure, not a silent success.
 */
export async function updateComment(
  commentId: string,
  updates: { body?: string; status?: 'open' | 'resolved' },
  workflowId: string,
): Promise<boolean> {
  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (updates.body !== undefined) updateData.body = updates.body
  if (updates.status !== undefined) updateData.status = updates.status

  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .update(updateData)
    .eq('id', commentId)
    .eq('workflow_id', workflowId)
    .select('id')

  return !error && Array.isArray(data) && data.length > 0
}

/**
 * Delete a comment (and its replies via FK cascade).
 *
 * `workflowId` is REQUIRED — same tenant-scoping contract as `updateComment`.
 * Returns whether a row was actually deleted.
 */
export async function deleteComment(commentId: string, workflowId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .delete()
    .eq('id', commentId)
    .eq('workflow_id', workflowId)
    .select('id')

  return !error && Array.isArray(data) && data.length > 0
}

/** Count open comments per node in a workflow. Returns a Map<nodeId, count>. */
export async function countOpenComments(workflowId: string): Promise<Record<string, number>> {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .select('node_id')
    .eq('workflow_id', workflowId)
    .eq('status', 'open')

  if (error || !data) return {}

  const counts: Record<string, number> = {}
  for (const row of data) {
    const nodeId = row.node_id as string
    counts[nodeId] = (counts[nodeId] ?? 0) + 1
  }
  return counts
}

/** Helper to convert a DB row to a NodeComment. */
function rowToComment(row: Record<string, unknown>): NodeComment {
  return {
    id: row.id as string,
    workflowId: row.workflow_id as string,
    nodeId: row.node_id as string,
    authorId: row.author_id as string | null,
    authorName: row.author_name as string,
    body: row.body as string,
    parentId: row.parent_id as string | null,
    status: row.status as 'open' | 'resolved',
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }
}
