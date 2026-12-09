'use client'

import { useEffect, useState } from 'react'
import { describeApiFailure } from '@/lib/api-failure'
import { api } from '@/lib/api-client'
import { Loader2, ThumbsDown, ThumbsUp } from 'lucide-react'
import type { AIEmployee } from '@/lib/office-types'
import type { AgentHistory } from '@/services/virtual-office/agent-history'
import type { Scorecard } from '@/services/virtual-office/agent-outcomes'

function money(value: number | null): string {
  if (value === null) return 'not priced'
  return value < 0.01 && value > 0 ? '<$0.01' : `$${value.toFixed(2)}`
}

const percent = (n: number | null) => (n === null ? 'n/a' : `${Math.round(n * 100)}%`)

export function AgentHistoryPanel({ agent }: { agent: AIEmployee }) {
  const [history, setHistory] = useState<AgentHistory | null>(null)
  const [error, setError] = useState('')
  const [card, setCard] = useState<Scorecard | null>(null)
  const [note, setNote] = useState('')
  const [tick, setTick] = useState(0)

  // The scorecard is a convenience: the history works without it.
  useEffect(() => {
    let cancelled = false
    void api.get<Scorecard>(`/api/v1/virtual-office/agents/${agent.id}/outcomes`).then(response => {
      if (!cancelled && response.success !== false && response.data) setCard(response.data)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [agent.id, tick])

  const rate = async (stepId: string, rating: 'up' | 'down') => {
    setNote('')
    try {
      const response = await api.post('/api/v1/virtual-office/feedback', { stepId, rating })
      if (response.success === false) setNote(response.error || 'Could not save the rating.')
      else setTick(n => n + 1)
    } catch (failure) { setNote(describeApiFailure(failure, 'Could not save the rating.').message) }
  }

  const changePause = async (pause: boolean) => {
    setNote('')
    try {
      const response = pause ? await api.post(`/api/v1/virtual-office/agents/${agent.id}/pause`, { reason: card?.concerns[0]?.message }) : await api.delete(`/api/v1/virtual-office/agents/${agent.id}/pause`)
      if (response.success === false) setNote(response.error || 'Could not change the agent.')
      else setTick(n => n + 1)
    } catch (failure) { setNote(describeApiFailure(failure, 'Could not change the agent.').message) }
  }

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
      {card && (
        <div className="space-y-1 rounded-md border border-slate-200 p-2" data-testid="agent-scorecard">
          <p className="text-[10px] font-semibold tracking-wider text-slate-500">HOW THE WORK WAS RECEIVED (LAST {card.windowDays} DAYS)</p>
          {card.paused && <p className="text-xs font-medium text-amber-700">Paused. {agent.name}'s desk is not running.{card.paused.reason ? ` ${card.paused.reason}` : ''}</p>}
          {card.health === 'not_enough_data'
            ? <p className="text-xs text-slate-500">Not enough results yet to judge. Reviews and thumbs build the score.</p>
            : <p className="text-xs text-slate-600">{card.score.runs} runs · {percent(card.score.completionRate)} finished · {percent(card.score.cleanApprovalRate)} approved as written · {percent(card.score.rejectionRate)} rejected · {card.score.thumbsUp} up, {card.score.thumbsDown} down</p>}
          {card.concerns.map(c => <p key={c.code} className="text-xs text-amber-700">{c.message}</p>)}
          {card.health === 'attention' && !card.paused && (
            <button type="button" className="rounded border border-amber-300 px-2 py-0.5 text-[11px] text-amber-800 hover:bg-amber-50" onClick={() => void changePause(true)}>Pause {agent.name}</button>
          )}
          {card.paused && <button type="button" className="rounded border border-slate-300 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50" onClick={() => void changePause(false)}>Resume {agent.name}</button>}
          {note && <p className="text-xs text-red-700">{note}</p>}
        </div>
      )}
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
                  {item.status === 'COMPLETED' && (
                    <div className="mt-1 flex gap-1">
                      <button type="button" aria-label="Good result" aria-pressed={card?.myThumbs[item.stepId] === 'up'} className={`rounded p-1 ${card?.myThumbs[item.stepId] === 'up' ? 'bg-emerald-100 text-emerald-700' : 'text-slate-400 hover:text-emerald-600'}`} onClick={() => void rate(item.stepId, 'up')}><ThumbsUp className="h-3 w-3" /></button>
                      <button type="button" aria-label="Poor result" aria-pressed={card?.myThumbs[item.stepId] === 'down'} className={`rounded p-1 ${card?.myThumbs[item.stepId] === 'down' ? 'bg-red-100 text-red-700' : 'text-slate-400 hover:text-red-600'}`} onClick={() => void rate(item.stepId, 'down')}><ThumbsDown className="h-3 w-3" /></button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
    </div>
  )
}
