'use client'

import { useEffect, useState } from 'react'
import { describeApiFailure } from '@/lib/api-failure'
import { api } from '@/lib/api-client'
import { Loader2 } from 'lucide-react'
import type { AIEmployee } from '@/lib/office-types'
import type { AgentHistory } from '@/services/virtual-office/agent-history'

function money(value: number | null): string {
  if (value === null) return 'not priced'
  return value < 0.01 && value > 0 ? '<$0.01' : `$${value.toFixed(2)}`
}

export function AgentHistoryPanel({ agent }: { agent: AIEmployee }) {
  const [history, setHistory] = useState<AgentHistory | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void api.get<AgentHistory>(`/api/v1/virtual-office/agents/${agent.id}/history`).then(response => {
      if (cancelled) return
      if (response.success === false) setError(response.error || 'Could not load the history.')
      else if (!response.data) setError('The history response was empty.')
      else setHistory(response.data)
    }).catch(failure => {
      if (!cancelled) setError(describeApiFailure(failure, 'Could not load the history.').message)
    })
    return () => { cancelled = true }
  }, [agent.id])

  return (
    <div className="space-y-2">
      <p className="text-[10px] font-semibold tracking-wider text-slate-500">WORK HISTORY</p>
      {error ? <p className="text-xs text-red-700">{error}</p>
        : !history ? <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-3 w-3 animate-spin" />Loading…</p>
        : history.items.length === 0 ? <p className="rounded-md border border-dashed border-slate-300 p-2 text-center text-xs text-slate-500">{agent.name} has not worked on a run yet.</p>
        : (
          <>
            <p className="text-xs text-slate-600">
              {history.totals.runs} run{history.totals.runs === 1 ? '' : 's'}{history.totals.failed ? `, ${history.totals.failed} failed` : ''} · {history.totals.tokens.toLocaleString()} tokens · {money(history.totals.costUsd)}
            </p>
            <ul className="max-h-56 space-y-1 overflow-y-auto pr-1" style={{ scrollbarWidth: 'thin' }}>
              {history.items.map(item => (
                <li key={item.stepId} className="rounded-md border border-slate-200 px-2 py-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-slate-700" title={item.subject}>{item.subject || 'Run'}</span>
                    <span className={`shrink-0 text-[10px] font-semibold ${item.status === 'COMPLETED' ? 'text-emerald-600' : item.status === 'FAILED' ? 'text-red-600' : 'text-slate-500'}`}>{item.status.toLowerCase()}</span>
                  </div>
                  <p className="text-[10px] text-slate-400">{new Date(item.startedAt).toLocaleString()} · {item.model ?? 'no model'} · {item.tokens.toLocaleString()} tokens · {money(item.costUsd)}</p>
                  {item.error ? <p className="text-[11px] text-red-600">{item.error}</p> : item.preview ? <p className="line-clamp-2 text-[11px] text-slate-600">{item.preview}</p> : null}
                </li>
              ))}
            </ul>
          </>
        )}
    </div>
  )
}
