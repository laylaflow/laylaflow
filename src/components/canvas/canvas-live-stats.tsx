'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'

type LiveStats = { running: number; startedLastMinute: number }

/** Live pill for the canvas header. Shows real org-wide run counts and stays hidden until the first load. */
export function CanvasLiveStats() {
  const [stats, setStats] = useState<LiveStats | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await api.get<LiveStats>('/api/v1/canvas/live-stats')
        if (!cancelled) setStats(res.success && res.data ? res.data : null)
      } catch {
        if (!cancelled) setStats(null)
      }
    }
    void load()
    const timer = window.setInterval(() => { void load() }, 15_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])

  if (!stats) return null
  return (
    <span
      data-testid="canvas-live-stats"
      className="hidden items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 md:inline-flex"
      title="Executions running now and started in the last minute, across this organisation"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
      Live · {stats.running} running · {stats.startedLastMinute} started / min
    </span>
  )
}
