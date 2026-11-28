'use client'

/**
 * Agent Desk Card — renders an AI agent's desk on the virtual office grid.
 *
 * Visual style: distinct from human desks — a darker card with a
 * pulsing status ring (green=active, amber=waiting, red=failed,
 * gray=completed), the model name, tool call count, token usage, and
 * child agent count. Clicking the card opens the agent tree + board
 * panel.
 */

import { Bot, Loader2 } from 'lucide-react'
import type { AgentDesk } from '@/services/virtual-office-agent-desks'

export interface AgentDeskCardProps {
  desk: AgentDesk
  onClick?: () => void
}

const STATUS_RING: Record<AgentDesk['status'], string> = {
  active: 'ring-emerald-400/60 animate-pulse',
  completed: 'ring-slate-500/30',
  failed: 'ring-rose-500/60',
}

const STATUS_DOT: Record<AgentDesk['status'], string> = {
  active: 'bg-emerald-400',
  completed: 'bg-slate-500',
  failed: 'bg-rose-500',
}

const STATUS_LABEL: Record<AgentDesk['status'], string> = {
  active: 'Working',
  completed: 'Completed',
  failed: 'Failed',
}

export function AgentDeskCard({ desk, onClick }: AgentDeskCardProps) {
  return (
    <button
      type="button"
      data-testid="agent-desk"
      data-desk-id={desk.id}
      data-status={desk.status}
      onClick={onClick}
      aria-label={`${desk.model || 'Agent'} desk, ${STATUS_LABEL[desk.status]}. Open the agent tree and board.`}
      className={`flex w-full cursor-pointer flex-col rounded-xl border border-white/10 bg-slate-900/80 p-3 text-left shadow-xl ring-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${STATUS_RING[desk.status]}`}
      style={{ gridColumnStart: desk.positionX + 1, gridRowStart: desk.positionY + 1 }}
    >
      <div className="flex items-center gap-2">
        <div className={`flex h-8 w-8 items-center justify-center rounded-full bg-violet-800`}>
          <Bot className="h-4 w-4 text-violet-200" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-violet-200">{desk.model || 'Agent'}</p>
          <p data-testid="agent-desk-status" className="flex items-center gap-1 text-[10px] text-slate-400">
            <span className={`inline-block h-1.5 w-1.5 rounded-full ${STATUS_DOT[desk.status]}`} />
            {STATUS_LABEL[desk.status]}
          </p>
        </div>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-1 text-center text-[9px] text-slate-500">
        <div className="rounded bg-slate-800 px-1 py-0.5">
          <span className="block font-semibold text-slate-300">{desk.toolCalls}</span>
          <span>tools</span>
        </div>
        <div className="rounded bg-slate-800 px-1 py-0.5">
          <span className="block font-semibold text-slate-300">{desk.totalTokens > 999 ? `${(desk.totalTokens / 1000).toFixed(1)}k` : desk.totalTokens}</span>
          <span>tokens</span>
        </div>
        <div className="rounded bg-slate-800 px-1 py-0.5">
          <span className="block font-semibold text-slate-300">{desk.childCount}</span>
          <span>children</span>
        </div>
      </div>
      {desk.status === 'active' && (
        <div className="mt-2 flex items-center justify-center gap-1 rounded-md bg-emerald-600/20 px-2 py-1 text-[9px] text-emerald-200">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          Running...
        </div>
      )}
    </button>
  )
}
