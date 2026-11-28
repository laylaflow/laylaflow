'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, CheckCircle2, Database, Loader2, RefreshCw, ShieldCheck, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { AreaHeading, EmptyState } from './office-workspace-primitives'
import { OfficeAssignedWorkPanel } from './office-assigned-work-panel'

type OfficeRun = {
  id: string; workflow_id: string; workflow_version: number; trigger_type: string; status: string
  current_node_id: string | null; error_code: string | null; error_message: string | null
  attempt: number; created_at: string; started_at: string | null; finished_at: string | null
}
type OfficeNotification = { id: string; workflow_id: string; run_id: string; node_id: string; title: string; message: string; severity: string; created_at: string }
type OfficeActivityEvent = { id: string; timestamp: string; kind: string; agentRunId: string; agentModel: string; summary: string; tone: string }
type RuntimeApproval = { id: string; runId: string; nodeId: string; title: string; message: string; createdAt: string; expiresAt?: string | null; workflowId: string; workflowName: string; triggerType: string }

export function OfficeActivityWorkspace({ canManage = false }: { canManage?: boolean }) {
  const [runs, setRuns] = useState<OfficeRun[]>([])
  const [notifications, setNotifications] = useState<OfficeNotification[]>([])
  const [events, setEvents] = useState<OfficeActivityEvent[]>([])
  const [approvals, setApprovals] = useState<RuntimeApproval[]>([])
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<string[]>([])
  const [actingApprovalId, setActingApprovalId] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [selectedRunDetail, setSelectedRunDetail] = useState<{ run: OfficeRun; steps: Array<{ node_id: string; node_type: string; position: number; status: string; input: unknown; output: unknown; error_code: string | null; error_message: string | null; started_at: string | null; finished_at: string | null }> } | null>(null)
  const [runDetailError, setRunDetailError] = useState<string | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)
  const [runActionId, setRunActionId] = useState<string | null>(null)
  const [feedbackApprovalId, setFeedbackApprovalId] = useState<string | null>(null)
  const [feedbackText, setFeedbackText] = useState('')
  const runDetailGeneration = useRef(0)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const [runResults, approvalResult] = await Promise.all([
        Promise.allSettled([
          api.get<{ items: OfficeRun[] }>('/api/v1/virtual-office/runs?limit=100'),
          api.get<{ items: OfficeNotification[] }>('/api/v1/virtual-office/notifications?limit=100'),
          api.get<{ events: OfficeActivityEvent[] }>('/api/v1/virtual-office/activity'),
        ]),
        canManage
          ? api.get<{ items: RuntimeApproval[] }>('/api/v1/virtual-office/runtime-approvals?limit=100').then(
              result => ({ status: 'fulfilled' as const, value: result }),
              reason => ({ status: 'rejected' as const, reason }),
            )
          : Promise.resolve(null),
      ])
      const nextErrors: string[] = []
      if (runResults[0].status === 'fulfilled' && runResults[0].value.success && runResults[0].value.data) setRuns(runResults[0].value.data.items)
      else nextErrors.push('execution history')
      if (runResults[1].status === 'fulfilled' && runResults[1].value.success && runResults[1].value.data) setNotifications(runResults[1].value.data.items)
      else nextErrors.push('notifications')
      if (runResults[2].status === 'fulfilled' && runResults[2].value.success && runResults[2].value.data) setEvents(runResults[2].value.data.events)
      else nextErrors.push('agent activity')
      if (canManage && approvalResult?.status === 'fulfilled' && approvalResult.value.success && approvalResult.value.data) {
        setApprovals(approvalResult.value.data.items)
      } else if (canManage) {
        setApprovals([])
        nextErrors.push('workflow approvals')
      } else {
        setApprovals([])
      }
      setErrors(nextErrors)
    } catch (cause) {
      setErrors([cause instanceof Error ? cause.message : 'Office activity refresh failed'])
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [canManage])

  useEffect(() => {
    let active = true
    void refresh()
    const timer = window.setInterval(() => { if (active) void refresh() }, 10000)
    return () => { active = false; window.clearInterval(timer) }
  }, [refresh])

  const inspectRun = useCallback(async (runId: string) => {
    const generation = ++runDetailGeneration.current
    setSelectedRunId(runId)
    setSelectedRunDetail(null)
    setRunDetailError(null)
    setRunDetailLoading(true)
    try {
      const response = await api.get<{ run: OfficeRun; steps: Array<{ node_id: string; node_type: string; position: number; status: string; input: unknown; output: unknown; error_code: string | null; error_message: string | null; started_at: string | null; finished_at: string | null }> }>(`/api/v1/virtual-office/runs/${encodeURIComponent(runId)}`)
      if (generation !== runDetailGeneration.current) return
      if (!response.success || !response.data) throw new Error(response.success ? 'No run details were returned' : response.error)
      setSelectedRunDetail(response.data)
    } catch (cause) {
      if (generation === runDetailGeneration.current) setRunDetailError(cause instanceof Error ? cause.message : 'Could not load the run details')
    } finally {
      if (generation === runDetailGeneration.current) setRunDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedRunId) return
    void inspectRun(selectedRunId)
    const timer = window.setInterval(() => { void inspectRun(selectedRunId) }, 5000)
    return () => {
      window.clearInterval(timer)
      runDetailGeneration.current += 1
    }
  }, [selectedRunId, inspectRun])

  const actOnRun = async (runId: string, action: 'cancel' | 'retry') => {
    if (!canManage || runActionId) return
    setRunActionId(runId)
    try {
      const response = await api.post(`/api/v1/virtual-office/runs/${encodeURIComponent(runId)}/${action}`, {})
      if (!response.success) throw new Error(response.error)
      toast.success(action === 'cancel' ? 'Office run cancelled' : 'Office run retry queued')
      await refresh()
      await inspectRun(runId)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : `Could not ${action} office run`)
    } finally { setRunActionId(null) }
  }

  const resolveApproval = async (approval: RuntimeApproval, decision: 'approved' | 'rejected' | 'sent_back', feedback?: string) => {
    if (actingApprovalId) return
    setActingApprovalId(approval.id)
    try {
      const result = await api.post(`/api/v1/virtual-office/approvals/${encodeURIComponent(approval.id)}`, {
        decision,
        ...(decision === 'sent_back' ? { feedback } : {}),
      })
      if (!result.success) throw new Error(result.error)
      toast.success(decision === 'approved'
        ? 'Workflow approval granted'
        : decision === 'sent_back'
          ? 'Sent back with feedback — the AI employee will revise and resubmit'
          : 'Workflow approval rejected')
      setFeedbackApprovalId(null)
      setFeedbackText('')
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not resolve workflow approval')
    } finally { setActingApprovalId(null) }
  }

  const activeRuns = runs.filter(run => ['queued', 'running', 'waiting_approval'].includes(run.status))
  const failedRuns = runs.filter(run => ['failed', 'outcome_unknown'].includes(run.status))
  const completeRuns = runs.filter(run => run.status === 'completed')

  return (
    <section data-testid="office-activity-workspace">
      <AreaHeading eyebrow="Operational control room" title="Office Activity"
        description="A shared view of independent office workflow runs, node-level manager approvals, AI employee tool activity and durable notifications."
        action={<button type="button" onClick={() => void refresh()} disabled={refreshing} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300 disabled:opacity-50"><RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}/>Refresh</button>} />
      {errors.length > 0 && <p role="status" className="mb-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-[10px] text-amber-200">Some office activity could not be loaded: {errors.join(', ')}. Refresh to retry.</p>}
      <div className="mb-4 rounded-xl border border-white/10 bg-[#111827] p-4">
        <OfficeAssignedWorkPanel canManage={canManage}/>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{activeRuns.length}</p><p className="text-[9px] text-slate-500">Active / waiting runs</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{completeRuns.length}</p><p className="text-[9px] text-slate-500">Completed in history</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{failedRuns.length}</p><p className="text-[9px] text-slate-500">Failed / uncertain runs</p></div>
        <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3"><p className="text-xl font-semibold text-amber-100">{approvals.length}</p><p className="text-[9px] text-amber-200/60">Workflow approvals</p></div>
      </div>
      {loading ? <p className="py-12 text-center text-xs text-slate-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin"/>Loading office activity…</p> : <div className="grid gap-4 2xl:grid-cols-2">
        <div className="rounded-xl border border-amber-300/20 bg-[#171b29] p-4">
          <div className="mb-3 flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-amber-300"/><h3 className="text-xs font-semibold text-amber-100">Human approval queue</h3><span className="ml-auto text-[9px] text-amber-200/60">{approvals.length} pending</span></div>
          {approvals.length === 0 ? <EmptyState title="No workflow approvals waiting" description="Approval nodes pause their workflow until a manager reviews the checkpoint." /> :
            <div className="max-h-[520px] space-y-2 overflow-y-auto">{approvals.map(approval => <article key={approval.id} className="rounded-lg border border-amber-300/10 bg-black/20 p-3">
              <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h4 className="text-[11px] font-semibold text-white">{approval.title}</h4><p className="mt-1 text-[9px] text-slate-500">{approval.workflowName} · {approval.triggerType} · node {approval.nodeId}</p></div>
                <span className="flex shrink-0 items-center gap-1.5">
                  {(() => {
                    if (!approval.expiresAt) return null
                    const minutesLeft = Math.round((new Date(approval.expiresAt).getTime() - Date.now()) / 60_000)
                    if (!Number.isFinite(minutesLeft) || minutesLeft <= 0) return null
                    const label = minutesLeft >= 60 ? `expires in ${Math.floor(minutesLeft / 60)}h ${minutesLeft % 60}m` : `expires in ${minutesLeft}m`
                    const urgent = minutesLeft <= 15
                    return <span data-testid="approval-expires-in" className={`rounded px-2 py-1 text-[8px] ${urgent ? 'bg-rose-400/15 text-rose-200' : 'bg-slate-700/60 text-slate-300'}`}>{label}</span>
                  })()}
                  <span className="rounded bg-amber-300/10 px-2 py-1 text-[8px] text-amber-200">Waiting</span>
                </span></div>
              {approval.message && <p className="mt-2 whitespace-pre-wrap break-words text-[10px] leading-4 text-slate-300">{approval.message}</p>}
              {feedbackApprovalId === approval.id && <div className="mt-2">
                <label className="text-[9px] font-semibold text-amber-200" htmlFor={`feedback-${approval.id}`}>Feedback for the AI employee</label>
                <textarea id={`feedback-${approval.id}`} value={feedbackText} onChange={event => setFeedbackText(event.target.value)} rows={3} maxLength={4000}
                  placeholder="e.g. Make it shorter and offer a 10% discount instead"
                  className="mt-1 w-full rounded-md border border-amber-300/20 bg-black/30 p-2 text-[10px] text-slate-200" />
                <div className="mt-1 flex justify-end gap-2">
                  <button type="button" onClick={() => { setFeedbackApprovalId(null); setFeedbackText('') }} className="rounded-md border border-white/10 px-2.5 py-1.5 text-[9px] text-slate-400">Cancel</button>
                  <button type="button" disabled={feedbackText.trim().length === 0 || Boolean(actingApprovalId)} onClick={() => void resolveApproval(approval, 'sent_back', feedbackText.trim())}
                    className="rounded-md bg-amber-500/90 px-2.5 py-1.5 text-[9px] font-semibold text-black disabled:opacity-50">{actingApprovalId === approval.id ? <Loader2 className="inline h-3 w-3 animate-spin"/> : null}Send back</button>
                </div>
              </div>}
              <div className="mt-3 flex items-center justify-between gap-2"><span className="font-mono text-[8px] text-slate-600">{approval.runId.slice(0, 20)}</span><div className="flex gap-2">
                <button type="button" onClick={() => void resolveApproval(approval, 'rejected')} disabled={Boolean(actingApprovalId)} className="rounded-md border border-rose-300/20 px-2.5 py-1.5 text-[9px] text-rose-200 disabled:opacity-50">Reject</button>
                <button type="button" onClick={() => { setFeedbackApprovalId(feedbackApprovalId === approval.id ? null : approval.id); setFeedbackText('') }} disabled={Boolean(actingApprovalId)} className="rounded-md border border-amber-300/30 px-2.5 py-1.5 text-[9px] text-amber-200 disabled:opacity-50">Revise…</button>
                <button type="button" onClick={() => void resolveApproval(approval, 'approved')} disabled={Boolean(actingApprovalId)} className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1.5 text-[9px] font-semibold text-white disabled:opacity-50">{actingApprovalId === approval.id ? <Loader2 className="h-3 w-3 animate-spin"/> : <CheckCircle2 className="h-3 w-3"/>}Approve</button>
              </div></div>
            </article>)}</div>}
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center gap-2"><Workflow className="h-4 w-4 text-violet-300"/><h3 className="text-xs font-semibold text-white">Office workflow executions</h3><span className="ml-auto text-[9px] text-slate-500">{runs.length} recent</span></div>
          {runs.length === 0 ? <EmptyState title="No office executions yet" description="Start a published workflow from its Manual Trigger, schedule, event or webhook." /> :
            <div className="max-h-[520px] space-y-2 overflow-y-auto">{runs.map(run => <article key={run.id} className="rounded-lg border border-white/5 bg-black/20 p-3">
              <div className="flex items-center justify-between gap-2"><span className="font-mono text-[9px] text-slate-400">{run.id}</span><span className={run.status === 'completed' ? 'text-[9px] text-emerald-300' : run.status === 'failed' || run.status === 'outcome_unknown' ? 'text-[9px] text-rose-300' : run.status === 'waiting_approval' ? 'text-[9px] text-amber-300' : 'text-[9px] text-cyan-300'}>{run.status.replaceAll('_', ' ')}</span></div>
              <p className="mt-1 text-[9px] text-slate-500">{run.trigger_type} · version {run.workflow_version} · attempt {run.attempt} · {new Date(run.created_at).toLocaleString()}</p>
              <button type="button" onClick={() => void inspectRun(run.id)} className="mt-2 rounded-md border border-violet-300/20 px-2.5 py-1.5 text-[9px] font-semibold text-violet-200">Inspect execution</button>
              {run.current_node_id && <p className="mt-1 text-[9px] text-cyan-200">Current node: {run.current_node_id}</p>}
              {run.error_code && <p className="mt-1 break-words text-[9px] text-rose-300">{run.error_code}: {run.error_message}</p>}
            </article>)}</div>}
          {selectedRunId && <div className="mt-3 rounded-xl border border-violet-300/15 bg-black/20 p-3" data-testid="office-run-detail">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><p className="text-[9px] font-semibold uppercase tracking-[.14em] text-violet-200">Execution inspector</p><p className="mt-1 font-mono text-[9px] text-slate-500">{selectedRunId}</p></div><button type="button" onClick={() => { setSelectedRunId(null); setSelectedRunDetail(null); setRunDetailError(null); runDetailGeneration.current += 1 }} className="text-[9px] text-slate-500">Close</button></div>
            {runDetailError && <p role="alert" className="text-[10px] text-rose-300">{runDetailError}</p>}
            {runDetailLoading && !selectedRunDetail && <p className="text-[10px] text-slate-500">Loading node execution checkpoints…</p>}
            {selectedRunDetail && <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] text-slate-300">{selectedRunDetail.run.trigger_type} · workflow version {selectedRunDetail.run.workflow_version} · attempt {selectedRunDetail.run.attempt}</span><span className="text-[9px] text-slate-500">{selectedRunDetail.steps.length} node checkpoints</span></div>
              {canManage && <div className="flex flex-wrap gap-2">
                {['queued','running','waiting_approval'].includes(selectedRunDetail.run.status) && <button type="button" onClick={() => void actOnRun(selectedRunId, 'cancel')} disabled={Boolean(runActionId)} className="rounded-md border border-rose-300/20 px-2.5 py-1.5 text-[9px] text-rose-200 disabled:opacity-50">{runActionId === selectedRunId ? 'Working…' : 'Cancel run'}</button>}
                {selectedRunDetail.run.status === 'failed' && <button type="button" onClick={() => void actOnRun(selectedRunId, 'retry')} disabled={Boolean(runActionId)} className="rounded-md border border-cyan-300/20 bg-cyan-300/5 px-2.5 py-1.5 text-[9px] text-cyan-200 disabled:opacity-50">{runActionId === selectedRunId ? 'Queueing…' : 'Retry safe run'}</button>}
              </div>}
              <div className="max-h-[520px] space-y-2 overflow-y-auto">{selectedRunDetail.steps.map(step => <article key={step.node_id} className="rounded-lg border border-white/5 bg-white/[.025] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] font-semibold text-white">{step.node_type.replaceAll('_',' ')} · {step.node_id}</span><span className={step.status === 'succeeded' ? 'text-[9px] text-emerald-300' : step.status === 'failed' ? 'text-[9px] text-rose-300' : step.status === 'waiting_approval' ? 'text-[9px] text-amber-200' : step.status === 'skipped' ? 'text-[9px] text-slate-500' : 'text-[9px] text-cyan-200'}>{step.status}</span></div>
                {step.error_code && <p className="mt-2 break-words text-[9px] text-rose-300">{step.error_code}: {step.error_message}</p>}
                {step.input !== null && step.input !== undefined && <details className="mt-2"><summary className="cursor-pointer text-[9px] text-slate-500">Input payload</summary><pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 text-[8px] text-slate-400">{JSON.stringify(step.input, null, 2)}</pre></details>}
                {step.output !== null && step.output !== undefined && <details className="mt-2" open><summary className="cursor-pointer text-[9px] text-slate-500">Recorded output</summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 text-[8px] text-slate-300">{JSON.stringify(step.output, null, 2)}</pre></details>}
                <p className="mt-2 text-[8px] text-slate-600">{step.started_at ? new Date(step.started_at).toLocaleString() : 'Not started'}{step.finished_at ? ` · ${new Date(step.finished_at).toLocaleString()}` : ''}</p>
              </article>)}</div>
            </div>}
          </div>}
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center gap-2"><Bot className="h-4 w-4 text-violet-300"/><h3 className="text-xs font-semibold text-white">AI employee activity</h3><span className="ml-auto text-[9px] text-slate-500">{events.length} events</span></div>
          {events.length === 0 ? <EmptyState title="No AI activity recorded" description="Agent tool calls, proposals and completed runs will appear here." /> :
            <div className="max-h-80 space-y-1.5 overflow-y-auto">{events.map(event => <div key={event.id} className="flex items-start gap-2 rounded-lg bg-black/20 p-2">
              <span className={`mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${event.tone === 'ok' ? 'bg-emerald-400' : event.tone === 'fail' ? 'bg-rose-400' : 'bg-cyan-400'}`}/>
              <div className="min-w-0 flex-1"><p className="text-[10px] leading-4 text-slate-300">{event.summary}</p><p className="mt-1 text-[8px] text-slate-600">{event.agentModel || 'AI employee'} · {new Date(event.timestamp).toLocaleString()}</p></div>
            </div>)}</div>}
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center gap-2"><Database className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-semibold text-white">Office notifications</h3><span className="ml-auto text-[9px] text-slate-500">{notifications.length} records</span></div>
          {notifications.length === 0 ? <EmptyState title="No office notifications" description="Notification nodes persist their result to the office inbox and link it to the originating run." /> :
            <div className="max-h-80 space-y-2 overflow-y-auto">{notifications.map(item => <article key={item.id} className="rounded-lg border border-white/5 bg-black/20 p-2.5">
              <div className="flex items-center justify-between gap-2"><h4 className="text-[10px] font-semibold text-slate-200">{item.title}</h4><span className={item.severity === 'error' ? 'text-[8px] text-rose-300' : item.severity === 'warning' ? 'text-[8px] text-amber-300' : item.severity === 'success' ? 'text-[8px] text-emerald-300' : 'text-[8px] text-cyan-300'}>{item.severity}</span></div>
              {item.message && <p className="mt-1 whitespace-pre-wrap break-words text-[9px] text-slate-400">{item.message}</p>}
              <p className="mt-1 text-[8px] text-slate-600">{new Date(item.created_at).toLocaleString()} · {item.run_id.slice(0, 16)}</p>
            </article>)}</div>}
        </div>
      </div>}
    </section>
  )
}
