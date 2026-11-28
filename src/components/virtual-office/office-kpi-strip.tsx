'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { summarizeRuns, type FlowNumbers, type LiveRun, type RunSummary } from '@/lib/office-floor-plan'

const POLL_MS = 20_000

interface Props {
  activeAgents: number
  onStats?: (numbers: FlowNumbers | null) => void
  onRuns?: (runs: LiveRun[]) => void
}

export function OfficeKpiStrip({ activeAgents, onStats, onRuns }: Props) {
  const [numbers, setNumbers] = useState<FlowNumbers | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ items: Array<RunSummary & LiveRun> }>('/api/v1/virtual-office/runs?limit=100')
      if (!result.success || !result.data) throw new Error('runs unavailable')
      const next = summarizeRuns(result.data.items, new Date())
      setNumbers(next)
      setFailed(false)
      onStats?.(next)
      onRuns?.(result.data.items)
    } catch {
      setFailed(true)
      onStats?.(null)
    }
  }, [onStats, onRuns])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load() }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  const cells: Array<{ label: string; value: number | null; tone: string }> = [
    { label: 'Running now', value: numbers?.running ?? null, tone: 'text-emerald-300' },
    { label: 'Waiting for approval', value: numbers?.waitingApproval ?? null, tone: 'text-amber-300' },
    { label: 'Failed (24h)', value: numbers?.failedToday ?? null, tone: numbers && numbers.failedToday > 0 ? 'text-rose-300' : 'text-slate-200' },
    { label: 'Runs (24h)', value: numbers?.runsToday ?? null, tone: 'text-sky-300' },
    { label: 'AI agents working', value: activeAgents, tone: 'text-violet-300' },
  ]

  return (
    <div data-testid="office-kpi-strip" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
      {cells.map(cell => (
        <div key={cell.label} className="rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2">
          <p className={`text-lg font-semibold tabular-nums ${cell.tone}`}>{cell.value === null ? '–' : cell.value}</p>
          <p className="text-[10px] text-slate-500">{cell.label}</p>
        </div>
      ))}
      {failed && <p role="status" className="col-span-full text-[10px] text-amber-300">Live run numbers could not be loaded. They will retry automatically.</p>}
    </div>
  )
}
