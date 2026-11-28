'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'

interface Controls {
  paused: boolean
  pausedAt: string | null
  maxConcurrentRunsPerWorkflow: number
  health: {
    total: number; completed: number; failed: number; needsCheck: number
    running: number; queued: number; waitingApproval: number
    successRate: number | null; oldestQueuedSeconds: number
    topFailures: Array<{ code: string; count: number }>
  }
}

const POLL_MS = 30_000
const FAILURE_LABEL: Record<string, string> = {
  OFFICE_APPROVAL_REJECTED: 'Approval rejected',
  OFFICE_APPROVAL_EXPIRED: 'Approval expired',
  OFFICE_NODE_OUTCOME_UNKNOWN: 'Needs a manual check',
  HTTP_TIMEOUT: 'Request timed out',
}
const humanize = (code: string) => FAILURE_LABEL[code] || code.toLowerCase().replace(/_/g, ' ')

/** Office health panel plus the pause-all switch and per-workflow run cap. */
export function OfficeControlsPanel({ canManage }: { canManage: boolean }) {
  const [controls, setControls] = useState<Controls | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const result = await api.get<Controls>('/api/v1/virtual-office/controls')
    if (result.success && result.data) { setControls(result.data); setError(null) }
    else setError('Office health could not be loaded.')
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load() }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const update = async (body: { paused?: boolean; maxConcurrentRunsPerWorkflow?: number }) => {
    if (saving) return
    setSaving(true)
    const result = await api.patch<Controls>('/api/v1/virtual-office/controls', body)
    setSaving(false)
    if (!result.success) { setError('Could not update office controls.'); return }
    setError(null)
    await load()
  }

  if (!controls) return error ? <p role="status" className="mb-3 text-[10px] text-amber-300">{error}</p> : null
  const h = controls.health
  const stuck = h.oldestQueuedSeconds > 300
  return (
    <section data-testid="office-controls-panel" aria-label="Office health" className="mb-4 rounded-xl border border-white/10 bg-slate-900/60 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className={`h-2 w-2 rounded-full ${controls.paused ? 'bg-amber-400' : stuck || h.needsCheck > 0 ? 'bg-rose-400' : 'bg-emerald-400'}`} aria-hidden />
        <p className="text-xs font-semibold text-slate-100">
          {controls.paused ? 'Office paused: no new runs will start' : stuck ? 'Runs are waiting longer than usual' : h.needsCheck > 0 ? 'Some runs need a manual check' : 'Office running normally'}
        </p>
        <p className="text-[10px] text-slate-400">
          Last 24h: {h.completed} done, {h.failed} failed{h.successRate !== null ? `, ${h.successRate}% success` : ''}{h.queued > 0 ? `, ${h.queued} queued` : ''}
        </p>
        {canManage && (
          <div className="ml-auto flex items-center gap-2">
            <label className="flex items-center gap-1 text-[10px] text-slate-400">
              Max runs per workflow
              <select value={controls.maxConcurrentRunsPerWorkflow} disabled={saving}
                onChange={event => void update({ maxConcurrentRunsPerWorkflow: Number(event.target.value) })}
                className="rounded border border-white/10 bg-slate-950 px-1 py-0.5 text-[10px] text-slate-200">
                {[1, 2, 3, 5, 10, 20, 50].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <button type="button" disabled={saving}
              onClick={() => { if (controls.paused || window.confirm('Pause the whole office? New runs stop until you resume. Runs already in progress will finish.')) void update({ paused: !controls.paused }) }}
              className={controls.paused ? 'rounded-full bg-emerald-500 px-3 py-1 text-[10px] font-semibold text-slate-950' : 'rounded-full border border-amber-400/60 px-3 py-1 text-[10px] font-semibold text-amber-300'}>
              {controls.paused ? 'Resume office' : 'Pause office'}
            </button>
          </div>
        )}
      </div>
      {h.topFailures.length > 0 && (
        <p className="mt-2 text-[10px] text-slate-400">Top problems: {h.topFailures.map(f => `${humanize(f.code)} (${f.count})`).join(' · ')}</p>
      )}
      {error && <p role="status" className="mt-2 text-[10px] text-amber-300">{error}</p>}
    </section>
  )
}
