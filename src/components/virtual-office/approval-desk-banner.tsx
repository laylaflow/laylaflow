'use client'

/**
 * Approval Desk Banner — the "Manager's Inbox" for Human Sign-Off.
 *
 * Shows pending agent action proposals as cards the user can review,
 * edit, and stamp (approve) or reject. Only expands when there are
 * pending items. This is the core "Human-in-the-Loop" differentiator.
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
  status: string
  agentModel: string
  createdAt: string
  overdue?: boolean
}

export function ApprovalDeskBanner({ refreshToken = 0 }: { refreshToken?: number } = {}) {
  const [approvals, setApprovals] = useState<ApprovalItem[]>([])
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState<string | null>(null)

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

  const approve = async (id: string) => {
    setActing(id)
    try {
      const result = await api.post(`/api/v1/ai/agent/proposals/${encodeURIComponent(id)}/execute`, {})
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

  const reject = async (id: string) => {
    setActing(id)
    try {
      const result = await api.post(`/api/v1/ai/agent/proposals/${encodeURIComponent(id)}/revoke`, {})
      if (result.success) {
        toast.success('Rejected', { description: 'The proposal has been sent back to the agent.' })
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
          <div key={item.id} data-testid="approval-item" className="flex items-center justify-between rounded-xl border border-amber-400/20 bg-slate-900 p-3">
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
                    onClick={() => void approve(item.id)}
                    className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-[10px] font-medium text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-3 w-3" /> Stamp
                  </button>
                  <button
                    data-testid="reject-button"
                    onClick={() => void reject(item.id)}
                    className="flex items-center gap-1 rounded-md bg-rose-600/80 px-3 py-1.5 text-[10px] font-medium text-white hover:bg-rose-700"
                  >
                    <XCircle className="h-3 w-3" /> Reject
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
