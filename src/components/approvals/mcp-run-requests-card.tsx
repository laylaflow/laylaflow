'use client'

import { useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { Clock3, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { usePendingMcpRuns, MCP_RUNS_CHANGED_EVENT } from '@/lib/use-pending-mcp-runs'
import { useAppStore } from '@/lib/store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const when = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? formatDistanceToNow(t, { addSuffix: true }) : 'soon' }

/** Runs that an MCP client asked for. A reviewer sees the workflow and a redacted input preview, then decides here. */
export function McpRunRequestsCard() {
  const user = useAppStore(s => s.user)
  const runs = usePendingMcpRuns(user?.role === 'owner' || user?.role === 'admin')
  const [busy, setBusy] = useState<string | null>(null)
  if (runs.count === 0) return null

  const decide = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(id)
    try {
      const response = await api.post<{ status: string; executionId?: string; error?: string }>(`/api/v1/mcp-run-requests/${id}`, { decision })
      const result = response.success ? response.data : undefined
      if (decision === 'reject') toast.success('Run rejected')
      else if (result?.status === 'failed') toast.error(result.error || 'The run could not start')
      else toast.success('Run approved and started')
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : 'Could not record the decision')
    } finally {
      setBusy(null)
      window.dispatchEvent(new Event(MCP_RUNS_CHANGED_EVENT))
    }
  }

  return (
    <Card className="border-amber-200 bg-amber-50/50" data-testid="mcp-runs-card">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><Clock3 className="size-4 text-amber-600" />MCP runs waiting ({runs.count})</CardTitle>
        <CardDescription>An MCP client asked to start these workflows. Check the input before you approve. Approving starts the run once.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {runs.items.map(item => {
          const blocked = item.requestedByYou && runs.soleReviewer === false
          return (
            <div key={item.id} className="rounded-md border bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{item.workflowName}</span>{item.requestedByYou && <Badge variant="outline" className="text-[10px]">{blocked ? 'Your token: needs another reviewer' : 'Your token'}</Badge>}</div>
                  <div className="text-xs text-slate-500">Token {item.tokenName} · requested {when(item.createdAt)} · expires {when(item.expiresAt)}</div>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={busy === item.id} onClick={() => void decide(item.id, 'reject')}>Reject</Button>
                  <Button size="sm" disabled={busy === item.id || blocked} title={blocked ? 'You own this token, so another owner or admin must approve it' : undefined} onClick={() => void decide(item.id, 'approve')}>{busy === item.id ? <Loader2 className="size-3.5 animate-spin" /> : 'Approve'}</Button>
                </div>
              </div>
              <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 text-xs">{item.inputPreview || '{}'}</pre>
              {item.inputTruncated && <p className="text-xs text-slate-500">Input shortened for display.</p>}
            </div>
          )
        })}
        {runs.count > runs.items.length && <p className="text-xs text-slate-500">Showing the newest {runs.items.length}.</p>}
      </CardContent>
    </Card>
  )
}
