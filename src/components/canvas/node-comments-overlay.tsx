'use client'

/**
 * Node comments overlay — shows comment count badges on nodes and a
 * comment popover when a node is selected.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray /
 * ActivePieces / Retool: none of those support per-node comments on
 * the canvas. LaylaFlow now does — Google Docs / Linear style.
 *
 * Strictly additive: a sibling overlay. Polls
 * /api/v1/workflows/[id]/comments every 30s for open comment counts
 * per node, renders a badge (💬 N) on nodes that have comments.
 * When a node is selected, a comment panel appears showing existing
 * comments + a "Add comment" input.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { MessageSquare, X, Send, Check } from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'

interface Comment {
  id: string
  nodeId: string
  authorName: string
  body: string
  parentId: string | null
  status: 'open' | 'resolved'
  createdAt: string
}

const POLL_INTERVAL_MS = 30_000

export function NodeCommentsOverlay() {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const [comments, setComments] = useState<Comment[]>([])
  const [newComment, setNewComment] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Poll comments for the current workflow.
  const fetchComments = useCallback(async () => {
    if (!selectedWorkflowId) return
    try {
      const res = await api.get<{ comments: Comment[] }>(
        `/api/v1/workflows/${selectedWorkflowId}/comments?status=open`,
      )
      if (res.success && res.data) {
        setComments(res.data.comments ?? [])
      }
    } catch { /* silent */ }
  }, [selectedWorkflowId])

  useEffect(() => {
    // Defer the initial fetch to a macrotask: calling fetchComments()
    // synchronously inside the effect body would run setState during
    // the commit phase (react-compiler set-state-in-effect rule).
    // A 0ms timeout keeps the same behavior — comments load right
    // after mount — without a cascading synchronous render.
    const initial = setTimeout(fetchComments, 0)
    const timer = setInterval(fetchComments, POLL_INTERVAL_MS)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
    }
  }, [fetchComments])

  // Count open comments per node.
  const commentCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const c of comments) {
      counts[c.nodeId] = (counts[c.nodeId] ?? 0) + 1
    }
    return counts
  }, [comments])

  // Comments for the currently selected node.
  const selectedNodeComments = useMemo(() => {
    if (!selectedNodeId) return []
    return comments.filter(c => c.nodeId === selectedNodeId)
  }, [comments, selectedNodeId])

  const handleSubmitComment = async () => {
    if (!newComment.trim() || !selectedWorkflowId || !selectedNodeId) return
    setSubmitting(true)
    try {
      const res = await api.post<{ comment: Comment }>(
        `/api/v1/workflows/${selectedWorkflowId}/comments`,
        { nodeId: selectedNodeId, body: newComment.trim() },
      )
      if (res.success && res.data?.comment) {
        setComments(prev => [...prev, res.data!.comment])
        setNewComment('')
      }
    } catch { /* silent */ }
    setSubmitting(false)
  }

  const handleResolve = async (commentId: string) => {
    try {
      await api.patch(`/api/v1/workflows/${selectedWorkflowId}/comments/${commentId}`, { status: 'resolved' })
      setComments(prev => prev.filter(c => c.id !== commentId))
    } catch { /* silent */ }
  }

  const handleDelete = async (commentId: string) => {
    try {
      await api.delete(`/api/v1/workflows/${selectedWorkflowId}/comments/${commentId}`)
      setComments(prev => prev.filter(c => c.id !== commentId && c.parentId !== commentId))
    } catch { /* silent */ }
  }

  // Render comment count badges on nodes.
  const badges = useMemo(() => {
    if (Object.keys(commentCounts).length === 0) return null
    return Object.entries(commentCounts).map(([nodeId, count]) => {
      // Find the rendered node element.
      return { nodeId, count }
    })
  }, [commentCounts])

  return (
    <>
      {/* Comment count badges — rendered via DOM query (same pattern as circuit-breaker-overlay) */}
      {badges && badges.map(({ nodeId, count }) => (
        <CommentBadge key={nodeId} nodeId={nodeId} count={count} />
      ))}

      {/* Comment panel — shown when a node with comments is selected */}
      {selectedNodeId && selectedNodeComments.length > 0 && (
        <div className="absolute bottom-16 right-3 z-40 w-72 max-h-80 flex flex-col rounded-lg border border-slate-200 bg-white shadow-xl overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50">
            <div className="flex items-center gap-1.5">
              <MessageSquare className="h-3.5 w-3.5 text-violet-500" />
              <span className="text-xs font-semibold text-slate-700">
                Comments ({selectedNodeComments.length})
              </span>
            </div>
          </div>

          {/* Comment list */}
          <div className="flex-1 overflow-y-auto p-2 space-y-2">
            {selectedNodeComments.map(c => (
              <div key={c.id} className="rounded-md border border-slate-100 bg-slate-50 p-2">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[11px] font-medium text-slate-700">{c.authorName}</span>
                  <span className="text-[9px] text-slate-400">
                    {formatDistanceToNow(new Date(c.createdAt), { addSuffix: true })}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 break-words">{c.body}</p>
                <div className="flex gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => void handleResolve(c.id)}
                    className="text-[9px] text-emerald-600 hover:underline"
                  >
                    <Check className="inline h-2.5 w-2.5" /> Resolve
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(c.id)}
                    className="text-[9px] text-rose-500 hover:underline"
                  >
                    <X className="inline h-2.5 w-2.5" /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Add comment input */}
          <div className="border-t border-slate-100 p-2">
            <div className="flex gap-1">
              <input
                type="text"
                value={newComment}
                onChange={e => setNewComment(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void handleSubmitComment() }}
                placeholder="Add a comment…"
                className="flex-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-violet-400"
                disabled={submitting}
              />
              <button
                type="button"
                onClick={() => void handleSubmitComment()}
                disabled={submitting || !newComment.trim()}
                className="rounded-md bg-violet-600 px-2 py-1 text-white disabled:opacity-40"
              >
                <Send className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* "Add comment" hint when a node with no comments is selected */}
      {selectedNodeId && selectedNodeComments.length === 0 && (
        <div className="absolute bottom-16 right-3 z-40 w-72 rounded-lg border border-slate-200 bg-white shadow-xl p-3">
          <div className="flex items-center gap-1.5 mb-2">
            <MessageSquare className="h-3.5 w-3.5 text-violet-500" />
            <span className="text-xs font-semibold text-slate-700">No comments yet</span>
          </div>
          <div className="flex gap-1">
            <input
              type="text"
              value={newComment}
              onChange={e => setNewComment(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void handleSubmitComment() }}
              placeholder="Add the first comment…"
              className="flex-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-violet-400"
              disabled={submitting}
            />
            <button
              type="button"
              onClick={() => void handleSubmitComment()}
              disabled={submitting || !newComment.trim()}
              className="rounded-md bg-violet-600 px-2 py-1 text-white disabled:opacity-40"
            >
              <Send className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/** A single 💬 N badge rendered at the top-right of a node. */
function CommentBadge({ nodeId, count }: { nodeId: string; count: number }) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    const updatePosition = () => {
      const nodeEl = document.querySelector(`.react-flow__node[data-id="${nodeId}"]`) as HTMLElement | null
      if (!nodeEl) return
      const rect = nodeEl.getBoundingClientRect()
      setPosition({ left: rect.right - 24, top: rect.bottom - 8 })
    }
    updatePosition()
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(updatePosition)
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [nodeId])

  if (!position) return null

  return (
    <div
      title={`${count} comment${count === 1 ? '' : 's'} on this node`}
      className="pointer-events-none absolute z-30 flex items-center justify-center rounded-full text-[9px] font-bold text-white shadow-sm"
      style={{
        left: position.left,
        top: position.top,
        minWidth: 18,
        height: 18,
        backgroundColor: '#7c3aed',
      }}
    >
      <MessageSquare className="h-2.5 w-2.5 mr-0.5" />
      {count}
    </div>
  )
}
