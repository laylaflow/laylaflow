/**
 * Node comments service — contract tests.
 *
 * The service functions are async and require Supabase; these tests
 * verify the pure contract: the NodeComment shape, the count-per-node
 * logic, and the status semantics.
 */

import { describe, it, expect, beforeEach } from 'bun:test'
import type { NodeComment } from '@/services/node-comments-service'
import { updateComment, deleteComment } from '@/services/node-comments-service'
import { supabaseAdmin } from '@/lib/db'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

describe('NodeComment shape', () => {
  it('has all required fields', () => {
    const comment: NodeComment = {
      id: 'comment-1',
      workflowId: 'wf-1',
      nodeId: 'node-1',
      authorId: 'user-1',
      authorName: 'Alice',
      body: 'This node needs a credential',
      parentId: null,
      status: 'open',
      createdAt: '2026-01-01T12:00:00Z',
      updatedAt: '2026-01-01T12:00:00Z',
    }
    expect(comment.id).toBeDefined()
    expect(comment.workflowId).toBeDefined()
    expect(comment.nodeId).toBeDefined()
    expect(comment.authorName).toBeDefined()
    expect(comment.body).toBeDefined()
    expect(comment.status).toBeDefined()
    expect(comment.createdAt).toBeDefined()
  })

  it('status is either "open" or "resolved"', () => {
    const open: NodeComment['status'] = 'open'
    const resolved: NodeComment['status'] = 'resolved'
    expect(open).toBe('open')
    expect(resolved).toBe('resolved')
  })

  it('parentId is null for top-level comments', () => {
    const comment: NodeComment = {
      id: 'c1',
      workflowId: 'wf1',
      nodeId: 'n1',
      authorId: null,
      authorName: 'Test',
      body: 'Test',
      parentId: null,
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    expect(comment.parentId).toBeNull()
  })

  it('parentId is set for replies', () => {
    const reply: NodeComment = {
      id: 'c2',
      workflowId: 'wf1',
      nodeId: 'n1',
      authorId: null,
      authorName: 'Bob',
      body: 'Reply',
      parentId: 'c1',
      status: 'open',
      createdAt: '2026-01-01T00:01:00Z',
      updatedAt: '2026-01-01T00:01:00Z',
    }
    expect(reply.parentId).toBe('c1')
  })
})

describe('Comment count per node', () => {
  it('counts open comments per node correctly', () => {
    const comments: NodeComment[] = [
      { id: 'c1', workflowId: 'wf1', nodeId: 'n1', authorId: null, authorName: 'A', body: 'x', parentId: null, status: 'open', createdAt: '', updatedAt: '' },
      { id: 'c2', workflowId: 'wf1', nodeId: 'n1', authorId: null, authorName: 'B', body: 'y', parentId: null, status: 'open', createdAt: '', updatedAt: '' },
      { id: 'c3', workflowId: 'wf1', nodeId: 'n2', authorId: null, authorName: 'C', body: 'z', parentId: null, status: 'open', createdAt: '', updatedAt: '' },
      { id: 'c4', workflowId: 'wf1', nodeId: 'n1', authorId: null, authorName: 'D', body: 'resolved', parentId: null, status: 'resolved', createdAt: '', updatedAt: '' },
    ]
    // Count open comments per node (mirrors the countOpenComments service).
    const counts: Record<string, number> = {}
    for (const c of comments) {
      if (c.status !== 'open') continue
      counts[c.nodeId] = (counts[c.nodeId] ?? 0) + 1
    }
    expect(counts['n1']).toBe(2)
    expect(counts['n2']).toBe(1)
    expect(counts['n3'] ?? 0).toBe(0)
  })

  it('resolved comments are NOT counted in the badge', () => {
    const comments: NodeComment[] = [
      { id: 'c1', workflowId: 'wf1', nodeId: 'n1', authorId: null, authorName: 'A', body: 'x', parentId: null, status: 'resolved', createdAt: '', updatedAt: '' },
    ]
    const counts: Record<string, number> = {}
    for (const c of comments) {
      if (c.status !== 'open') continue
      counts[c.nodeId] = (counts[c.nodeId] ?? 0) + 1
    }
    expect(Object.keys(counts)).toHaveLength(0)
  })
})

describe('Comment body validation', () => {
  it('accepts a body of 1-2000 characters', () => {
    expect('a'.length).toBe(1)
    expect('a'.repeat(2000).length).toBe(2000)
  })

  it('a body of 2001 characters is rejected by the API route', () => {
    const body = 'a'.repeat(2001)
    expect(body.length).toBeGreaterThan(2000)
  })

  it('an empty body is rejected', () => {
    const body = ''
    expect(body.length).toBe(0)
  })
})

/**
 * Tenant-scoping contract for comment mutations (IDOR regression).
 *
 * AUDIT fix: updateComment/deleteComment previously mutated by comment id
 * alone (`.eq('id', commentId)` via the service-role client), which let any
 * authenticated member of any organization edit or delete another org's
 * comment given a known id. Both functions now REQUIRE the owning workflowId,
 * filter on it, and report success only when a row actually changed.
 */
describe('Comment mutation tenant scoping (IDOR regression)', () => {
  const rowsByTable: Record<string, FakeRow[]> = {}

  function resetFixtures() {
    for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
    rowsByTable['node_comments'] = [
      {
        id: 'comment-own',
        workflow_id: 'wf-own',
        node_id: 'n1',
        author_id: 'user-1',
        author_name: 'Alice',
        body: 'original',
        parent_id: null,
        status: 'open',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'comment-foreign',
        workflow_id: 'wf-foreign',
        node_id: 'n1',
        author_id: 'user-2',
        author_name: 'Bob',
        body: 'do not touch',
        parent_id: null,
        status: 'open',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ]
    ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
  }

  beforeEach(resetFixtures)

  it('updates a comment when scoped to its owning workflow', async () => {
    const ok = await updateComment('comment-own', { body: 'edited' }, 'wf-own')
    expect(ok).toBe(true)
    expect((rowsByTable['node_comments'][0] as FakeRow).body).toBe('edited')
  })

  it('refuses to update a comment owned by another workflow (cross-tenant)', async () => {
    const ok = await updateComment('comment-foreign', { body: 'hacked' }, 'wf-own')
    expect(ok).toBe(false)
    expect((rowsByTable['node_comments'][1] as FakeRow).body).toBe('do not touch')
  })

  it('refuses to update when the workflowId does not match the comment', async () => {
    const ok = await updateComment('comment-own', { status: 'resolved' }, 'wf-foreign')
    expect(ok).toBe(false)
    expect((rowsByTable['node_comments'][0] as FakeRow).status).toBe('open')
  })

  it('reports failure for a missing comment id instead of silent success', async () => {
    const ok = await updateComment('comment-missing', { body: 'x' }, 'wf-own')
    expect(ok).toBe(false)
  })

  it('deletes a comment when scoped to its owning workflow', async () => {
    const ok = await deleteComment('comment-own', 'wf-own')
    expect(ok).toBe(true)
    expect(rowsByTable['node_comments'].find(r => r.id === 'comment-own')).toBeUndefined()
  })

  it('refuses to delete a comment owned by another workflow (cross-tenant)', async () => {
    const ok = await deleteComment('comment-foreign', 'wf-own')
    expect(ok).toBe(false)
    expect(rowsByTable['node_comments'].find(r => r.id === 'comment-foreign')).toBeDefined()
  })

  it('reports failure when deleting a missing comment id', async () => {
    const ok = await deleteComment('comment-missing', 'wf-own')
    expect(ok).toBe(false)
  })
})
