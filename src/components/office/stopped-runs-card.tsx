'use client'

// Runs that stopped, with the reason in plain words. A run a restart interrupted can be resumed from the
// step it stopped at; a step that reaches an outside app asks for a confirmation first.

import { useState } from 'react'
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { OfficeRun } from '@/lib/office-types'
import { isInterruptedRunError } from '@/services/virtual-office/office-resume-safety'

export type ResumeResult = { ok: true } | { ok: false; needsConfirm: boolean; message: string }

export function StoppedRunsCard({ runs, onResume }: { runs: OfficeRun[]; onResume: (runId: string, confirmed: boolean) => Promise<ResumeResult> }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<Record<string, string>>({})

  const stopped = runs.filter(run => run.status === 'failed').slice(0, 5)
  if (stopped.length === 0) return null

  async function resume(runId: string, confirmed: boolean) {
    setBusy(runId)
    setProblem(prev => ({ ...prev, [runId]: '' }))
    const result = await onResume(runId, confirmed)
    setBusy(null)
    if (result.ok) {
      setConfirming(prev => { const next = { ...prev }; delete next[runId]; return next })
      return
    }
    if (result.needsConfirm) setConfirming(prev => ({ ...prev, [runId]: result.message }))
    else setProblem(prev => ({ ...prev, [runId]: result.message }))
  }

  return (
    <div className="mt-4 rounded-lg border border-red-200 bg-red-50/50 p-3" data-testid="stopped-runs">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-red-900"><AlertTriangle className="h-3.5 w-3.5" />Stopped runs</p>
      <ul className="mt-2 space-y-2">
        {stopped.map(run => (
          <li key={run.id} className="rounded-md border border-red-100 bg-white p-2.5">
            <p className="text-xs font-semibold text-slate-800">{run.workflowName ? `${run.workflowName}: ` : ''}{run.subject}</p>
            <p className="mt-1 text-[11px] text-red-700">{run.error || 'This run stopped without a recorded reason.'}</p>
            {isInterruptedRunError(run.error) && (
              <div className="mt-2">
                {confirming[run.id] ? (
                  <div className="space-y-1.5">
                    <p className="text-[11px] text-amber-800">{confirming[run.id]}</p>
                    <div className="flex gap-2">
                      <Button size="sm" className="h-7 bg-amber-600 hover:bg-amber-500" disabled={busy === run.id} onClick={() => void resume(run.id, true)} data-testid="resume-confirm">
                        {busy === run.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                        I checked, resume anyway
                      </Button>
                      <Button size="sm" variant="outline" className="h-7" disabled={busy === run.id} onClick={() => setConfirming(prev => { const next = { ...prev }; delete next[run.id]; return next })}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" className="h-7" disabled={busy === run.id} onClick={() => void resume(run.id, false)} data-testid="resume-run">
                    {busy === run.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                    Resume from where it stopped
                  </Button>
                )}
                {problem[run.id] && <p className="mt-1 text-[11px] text-red-600">{problem[run.id]}</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
