'use client'

// Right-rail run panels for the Office Node Studio: office notifications,
// execution history with the run-detail drill-down, and the pending
// approvals inbox with the send-back-with-feedback revision loop.

import { Activity, ShieldCheck } from 'lucide-react'
import type { Approval, OfficeNotification, OfficeRun, OfficeRunDetail } from './office-flow-model'

export function OfficeNotificationsPanel({
  officeNotifications,
  officeNotificationsError,
  refreshOfficeNotifications,
}: {
  officeNotifications: OfficeNotification[]
  officeNotificationsError: string | null
  refreshOfficeNotifications: () => void | Promise<void>
}) {
  return <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
    <div className="mb-2 flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-amber-200"><Activity className="h-3.5 w-3.5"/>Office notifications</div><button type="button" onClick={() => void refreshOfficeNotifications()} className="text-[9px] text-violet-300">Refresh</button></div>
    {officeNotificationsError && <p role="status" className="mb-2 text-[9px] text-rose-300">{officeNotificationsError}</p>}
    {officeNotifications.length === 0 ? <p className="text-[9px] text-slate-500">No office notifications recorded for this workflow.</p> : <div className="max-h-52 space-y-1.5 overflow-y-auto">
      {officeNotifications.map(notification => <article key={notification.id} className="rounded-lg border border-white/5 bg-white/[.03] p-2">
        <div className="flex items-center justify-between gap-2"><span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-slate-200">{notification.title}</span><span className={notification.severity === 'error' ? 'text-[8px] text-rose-300' : notification.severity === 'warning' ? 'text-[8px] text-amber-300' : notification.severity === 'success' ? 'text-[8px] text-emerald-300' : 'text-[8px] text-cyan-300'}>{notification.severity}</span></div>
        {notification.message && <p className="mt-1 whitespace-pre-wrap break-words text-[9px] text-slate-400">{notification.message}</p>}
        <p className="mt-1 text-[8px] text-slate-600">{new Date(notification.created_at).toLocaleString()} · {notification.run_id.slice(0, 14)}</p>
      </article>)}
    </div>}
  </div>
}

export function OfficeExecutionHistoryPanel({
  canManage,
  runs,
  runsError,
  refreshRuns,
  inspectRun,
  selectedRunId,
  closeRunDetail,
  runDetail,
  runDetailError,
  retryingRunId,
  retryOfficeRun,
  cancellingRunId,
  cancelOfficeRun,
}: {
  canManage: boolean
  runs: OfficeRun[]
  runsError: string | null
  refreshRuns: () => void | Promise<void>
  inspectRun: (runId: string) => void | Promise<void>
  selectedRunId: string | null
  closeRunDetail: () => void
  runDetail: OfficeRunDetail | null
  runDetailError: string | null
  retryingRunId: string | null
  retryOfficeRun: (runId: string) => void | Promise<void>
  cancellingRunId: string | null
  cancelOfficeRun: (runId: string) => void | Promise<void>
}) {
  return <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
    <div className="mb-2 flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-slate-200"><Activity className="h-3.5 w-3.5"/>Execution history</div><button type="button" onClick={() => void refreshRuns()} className="text-[9px] text-violet-300">Refresh</button></div>
    {runsError && <p role="status" className="mb-2 text-[9px] text-rose-300">{runsError}</p>}
    {runs.length === 0 ? <p className="text-[9px] text-slate-500">No office runs yet.</p> : <div className="max-h-44 space-y-1.5 overflow-y-auto">{runs.map(run => <button type="button" key={run.id} onClick={() => void inspectRun(run.id)} aria-pressed={selectedRunId === run.id} className={`block w-full rounded-lg border p-2 text-left ${selectedRunId === run.id ? 'border-violet-300/30 bg-violet-300/10' : 'border-white/5 bg-white/[.03]'}`}><div className="flex items-center justify-between gap-2"><span className="font-mono text-[8px] text-slate-400">{run.id.slice(0,18)}</span><span className={run.status === 'completed' ? 'text-[9px] text-emerald-300' : run.status === 'failed' || run.status === 'outcome_unknown' ? 'text-[9px] text-rose-300' : run.status === 'waiting_approval' ? 'text-[9px] text-amber-300' : 'text-[9px] text-cyan-300'}>{run.status.replaceAll('_',' ')}</span></div><p className="mt-1 text-[8px] text-slate-500">{run.trigger_type} · attempt {run.attempt} · {new Date(run.created_at).toLocaleString()}</p>{run.error_code && <p className="mt-1 text-[8px] text-rose-300">{run.error_code}: {run.error_message}</p>}</button>)}</div>}
    {selectedRunId && <div className="mt-3 rounded-lg border border-violet-300/15 bg-black/20 p-2">
      <div className="mb-2 flex items-center justify-between"><span className="text-[9px] font-semibold text-violet-200">Run detail · {selectedRunId.slice(0,16)}</span><button type="button" onClick={closeRunDetail} className="text-[9px] text-slate-500">Close</button></div>
      {runDetailError && <p role="status" className="text-[9px] text-rose-300">{runDetailError}</p>}
      {!runDetail && !runDetailError && <p className="text-[9px] text-slate-500">Loading node execution details…</p>}
      {runDetail && <div className="space-y-2">
        {runDetail.run.status === 'failed' && <button type="button" disabled={!canManage || retryingRunId !== null} onClick={() => void retryOfficeRun(runDetail.run.id)} className="w-full rounded-md border border-cyan-300/20 bg-cyan-300/10 px-2 py-2 text-[9px] font-semibold text-cyan-100 disabled:opacity-40">{retryingRunId === runDetail.run.id ? 'Queueing safe retry…' : 'Retry failed run'}</button>}
        {['queued','running','waiting_approval'].includes(runDetail.run.status) && <button type="button" disabled={!canManage || cancellingRunId !== null} onClick={() => void cancelOfficeRun(runDetail.run.id)} className="w-full rounded-md border border-rose-300/20 bg-rose-300/10 px-2 py-2 text-[9px] font-semibold text-rose-100 disabled:opacity-40">{cancellingRunId === runDetail.run.id ? 'Cancelling…' : 'Cancel office run'}</button>}
        <div className="max-h-72 space-y-2 overflow-y-auto">
        {runDetail.steps.map(step => <div key={step.node_id} className="rounded-md border border-white/5 bg-white/[.03] p-2">
          <div className="flex items-center justify-between gap-2"><span className="text-[9px] font-semibold text-slate-200">{step.node_id}</span><span className={step.status === 'succeeded' ? 'text-[8px] text-emerald-300' : step.status === 'failed' ? 'text-[8px] text-rose-300' : step.status === 'waiting_approval' ? 'text-[8px] text-amber-300' : 'text-[8px] text-slate-400'}>{step.status}</span></div>
          <p className="mt-1 text-[8px] text-slate-500">{step.node_type} · position {step.position + 1}</p>
          {step.error_code && <p className="mt-1 break-words text-[8px] text-rose-300">{step.error_code}: {step.error_message}</p>}
          {step.output !== null && step.output !== undefined && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-1.5 text-[8px] text-slate-400">{JSON.stringify(step.output, null, 2)}</pre>}
        </div>)}
        </div>
      </div>}
    </div>}
  </div>
}

export function OfficeApprovalsPanel({
  canManage,
  approvals,
  feedbackApprovalId,
  setFeedbackApprovalId,
  feedbackText,
  setFeedbackText,
  resolveApproval,
}: {
  canManage: boolean
  approvals: Approval[]
  feedbackApprovalId: string | null
  setFeedbackApprovalId: (approvalId: string | null) => void
  feedbackText: string
  setFeedbackText: (text: string) => void
  resolveApproval: (approvalId: string, decision: 'approved' | 'rejected' | 'sent_back', feedback?: string) => void | Promise<void>
}) {
  if (approvals.length === 0) return null
  return <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3">
    <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-amber-200"><ShieldCheck className="h-3.5 w-3.5"/>Pending office approvals</div>
    {approvals.map(approval => <div key={approval.id} className="mb-2 rounded-lg border border-amber-300/10 bg-black/20 p-2"><p className="text-[10px] font-semibold text-white">{approval.title}</p><p className="mt-1 text-[9px] text-slate-400">{approval.message}</p><p className="mt-1 font-mono text-[8px] text-slate-500">{approval.run_id}</p>
      {feedbackApprovalId === approval.id && <div className="mt-2">
        <label className="text-[9px] font-semibold text-amber-200" htmlFor={`studio-feedback-${approval.id}`}>Feedback for the AI employee</label>
        <textarea id={`studio-feedback-${approval.id}`} value={feedbackText} onChange={event => setFeedbackText(event.target.value)} rows={3} maxLength={4000} placeholder="e.g. Make it shorter and offer a 10% discount instead" className="mt-1 w-full rounded-md border border-amber-300/20 bg-black/30 p-2 text-[10px] text-slate-200"/>
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" onClick={() => setFeedbackApprovalId(null)} className="rounded-md border border-white/10 px-2 py-1 text-[9px] text-slate-400">Cancel</button>
          <button type="button" disabled={feedbackText.trim().length === 0} onClick={() => void resolveApproval(approval.id, 'sent_back', feedbackText.trim())} className="rounded-md bg-amber-500/90 px-2 py-1 text-[9px] font-semibold text-black disabled:opacity-50">Send back</button>
        </div>
      </div>}
      <div className="mt-2 flex gap-2"><button type="button" onClick={() => void resolveApproval(approval.id, 'approved')} disabled={!canManage} className="rounded-md bg-emerald-700 px-2 py-1 text-[9px] text-white">Approve</button><button type="button" onClick={() => { setFeedbackApprovalId(feedbackApprovalId === approval.id ? null : approval.id); setFeedbackText('') }} disabled={!canManage} className="rounded-md border border-amber-300/30 px-2 py-1 text-[9px] text-amber-200">Revise…</button><button type="button" onClick={() => void resolveApproval(approval.id, 'rejected')} disabled={!canManage} className="rounded-md bg-rose-900 px-2 py-1 text-[9px] text-white">Reject</button></div></div>)}
  </div>
}
