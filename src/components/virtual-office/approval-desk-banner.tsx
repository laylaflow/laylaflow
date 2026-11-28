'use client'

/**
 * Approval Desk Banner — the "Manager's Inbox" for Human Sign-Off.
 *
 * Shows pending agent action proposals as cards the user can review,
 * stamp (approve), or reject with a written note. This is the core
 * "Human-in-the-Loop" differentiator.
 *
 * Decisions use the payload-hash CAS endpoints: stamping executes the
 * approved proposal, rejecting records the decision (with the reviewer's
 * note) without executing anything.
 */

import { useState, useEffect, useCallback } from 'react'
import { CheckCircle2, XCircle, Inbox, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

interface ApprovalItem {
  id: string
  runId: string
  integrationId: string
  operation: string
  title: string
  summary: string
  actionPayload: unknown
  payloadSha256?: string | null
  status: string
  agentModel: string
  createdAt: string
  overdue?: boolean
}

export function ApprovalDeskBanner({ refreshToken = 0 }: { refreshToken?: number } = {}) {
  const [approvals, setApprovals] = useState<ApprovalItem[]>([])
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState<string | null>(null)
  const [noteForId, setNoteForId] = useState<string | null>(null)
  const [noteText, setNoteText] = useState('')

  const refresh = useCallback(async () => {
    const result = await api.get<{ approvals: ApprovalItem[]; count: number }>('/api/v1/virtual-office/approvals')
    if (result.success && result.data) {
      setApprovals(result.data.approvals)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh().catch(() => setLoading(false))
    const interval = setInterval(() => void refresh().catch(() => {}), 30_000)
    return () => clearInterval(interval)
  }, [refresh, refreshToken])

  const approve = async (item: ApprovalItem) => {
    if (!item.payloadSha256) {
      toast.error('This proposal is missing its payload hash — refresh the inbox and try again.')
      return
    }
    setActing(item.id)
    try {
      const result = await api.post(`/api/v1/ai/agent/proposals/${encodeURIComponent(item.id)}/execute`, { payloadSha256: item.payloadSha256 })
      if (result.success) {
        toast.success('Stamped & approved', { description: 'The agent will proceed with the action.' })
        void refresh()
      } else {
        toast.error(result.error || 'Approval failed')
      }
    } catch {
      toast.error('Approval request failed')
    } finally {
      setActing(null)
    }
  }

  const reject = async (item: ApprovalItem) => {
    if (!item.payloadSha256) {
      toast.error('This proposal is missing its payload hash — refresh the inbox and try again.')
      return
    }
    setActing(item.id)
    try {
      const result = await api.patch(`/api/v1/ai/agent/proposals/${encodeURIComponent(item.id)}`, {
        status: 'rejected',
        payloadSha256: item.payloadSha256,
        ...(noteText.trim() ? { note: noteText.trim().slice(0, 2000) } : {}),
      })
      if (result.success) {
        toast.success('Rejected', { description: noteText.trim() ? 'Your note was recorded with the decision.' : 'The proposal has been sent back to the agent.' })
        setNoteForId(null)
        setNoteText('')
        void refresh()
      } else {
        toast.error(result.error || 'Rejection failed')
      }
    } catch {
      toast.error('Rejection request failed')
    } finally {
      setActing(null)
    }
  }

  if (loading || approvals.length === 0) return null

  return (
    <div data-testid="approval-desk-banner" className="mb-5 rounded-2xl border border-amber-400/30 bg-amber-900/20 p-4">
      <div className="mb-3 flex items-center gap-2">
        <Inbox className="h-5 w-5 text-amber-400" />
        <h2 className="text-sm font-semibold text-amber-200">
          {approvals.length} item{approvals.length === 1 ? '' : 's'} waiting for your stamp
        </h2>
      </div>
      <div className="space-y-2">
        {approvals.map((item) => (
          <div key={item.id} data-testid="approval-item" className="rounded-xl border border-amber-400/20 bg-slate-900 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-violet-700/40 px-1.5 py-0.5 text-[9px] font-medium text-violet-200">{item.agentModel || 'Agent'}</span>
                  {item.overdue && <span data-testid="approval-overdue" className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200">Overdue</span>}
                  <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[9px] text-slate-300">{item.integrationId} · {item.operation}</span>
                </div>
                <p className="mt-1 truncate text-xs font-semibold text-slate-200">{item.title}</p>
                <p className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">{item.summary}</p>
              </div>
              <div className="flex items-center gap-2 pl-3">
                {acting === item.id ? (
                  <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                ) : (
                  <>
                    <button
                      data-testid="approve-button"
                      onClick={() => void approve(item)}
                      className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-[10px] font-medium text-white hover:bg-emerald-700"
                    >
                      <CheckCircle2 className="h-3 w-3" /> Stamp
                    </button>
                    <button
                      data-testid="reject-button"
                      onClick={() => { setNoteForId(noteForId === item.id ? null : item.id); setNoteText('') }}
                      className="flex items-center gap-1 rounded-md bg-rose-600/80 px-3 py-1.5 text-[10px] font-medium text-white hover:bg-rose-700"
                    >
                      <XCircle className="h-3 w-3" /> Reject
                    </button>
                  </>
                )}
              </div>
            </div>
            {noteForId === item.id && (
              <div className="mt-2 border-t border-amber-400/10 pt-2">
                <label className="text-[10px] font-medium text-amber-200" htmlFor={`banner-note-${item.id}`}>
                  Note for the record (why you rejected this)
                </label>
                <textarea
                  id={`banner-note-${item.id}`}
                  value={noteText}
                  onChange={event => setNoteText(event.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder="e.g. The customer already has a 15% discount — call them instead."
                  className="mt-1 w-full rounded-md border border-amber-400/20 bg-black/30 p-2 text-xs text-slate-200"
                />
                <div className="mt-1 flex justify-end gap-2">
                  <button type="button" onClick={() => { setNoteForId(null); setNoteText('') }} className="rounded-md border border-white/10 px-3 py-1.5 text-[10px] text-slate-400">Cancel</button>
                  <button
                    type="button"
                    disabled={acting === item.id}
                    onClick={() => void reject(item)}
                    className="rounded-md bg-rose-600 px-3 py-1.5 text-[10px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    Confirm reject
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
