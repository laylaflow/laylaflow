'use client'

/**
 * Office Activity Feed — the live office ticker (bottom drawer).
 *
 * Shows a chronological audit log of agent actions in plain English:
 * tool calls, proposals, run completions/failures. The UI renders
 * this as a collapsible panel below the office grid.
 */

import { useState, useEffect } from 'react'
import { Activity as ActivityIcon, ChevronDown, ChevronUp } from 'lucide-react'
import { api } from '@/lib/api-client'

interface ActivityEvent {
  id: string
  timestamp: string
  kind: 'tool_call' | 'proposal' | 'run_completed' | 'run_failed'
  agentRunId: string
  agentModel: string
  summary: string
  tone: 'ok' | 'fail' | 'info'
}

const TONE_COLORS: Record<ActivityEvent['tone'], string> = {
  ok: 'text-emerald-400',
  fail: 'text-rose-400',
  info: 'text-cyan-400',
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  } catch {
    return iso
  }
}

export function OfficeActivityFeed() {
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    const load = () =>
      api.get<{ events: ActivityEvent[]; count: number }>('/api/v1/virtual-office/activity')
        .then((result) => {
          if (!active) return
          if (result.success && result.data) setEvents(result.data.events)
          setLoading(false)
        })
        .catch(() => { if (active) setLoading(false) })
    void load()
    const interval = setInterval(() => void load(), 15_000)
    return () => { active = false; clearInterval(interval) }
  }, [])

  if (loading && events.length === 0) return null

  return (
    <div data-testid="office-activity-feed" className="mt-5 rounded-2xl border border-white/10 bg-slate-900/40">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between p-3"
      >
        <div className="flex items-center gap-2">
          <ActivityIcon className="h-4 w-4 text-cyan-400" />
          <span className="text-xs font-semibold text-slate-300">Live Office Activity</span>
          <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-500">{events.length}</span>
        </div>
        {expanded ? <ChevronUp className="h-4 w-4 text-slate-500" /> : <ChevronDown className="h-4 w-4 text-slate-500" />}
      </button>
      {expanded && (
        <div className="max-h-64 overflow-auto px-3 pb-3">
          {events.length === 0 ? (
            <p className="py-4 text-center text-[10px] text-slate-500">No activity yet today.</p>
          ) : (
            <div className="space-y-1">
              {events.map((event) => (
                <div key={event.id} data-testid="activity-event" className="flex items-start gap-2 rounded-md px-2 py-1 text-[10px] hover:bg-slate-800/50">
                  <span className="shrink-0 font-mono text-slate-600">{formatTime(event.timestamp)}</span>
                  <span className={`shrink-0 font-medium ${TONE_COLORS[event.tone]}`}>
                    {event.tone === 'ok' ? '•' : event.tone === 'fail' ? '✕' : '→'}
                  </span>
                  <span className="min-w-0 flex-1 text-slate-300">{event.summary}</span>
                  {event.agentModel && <span className="shrink-0 text-slate-600">({event.agentModel})</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
