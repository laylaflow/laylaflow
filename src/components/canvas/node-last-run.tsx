'use client'

/**
 * "Last run" block at the top of a step's panel: what this one step did in the workflow's most recent run, from the
 * records the run actually wrote. Tokens appear only when the provider reported them; cost is never guessed.
 */

import { memo, useEffect } from 'react'
import { useAppStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { latestStepRecord, summarizeStepRun } from '@/lib/node-last-run'
import { formatRunDuration } from './last-run-story'

const TONE: Record<string, string> = {
  ok: 'bg-emerald-500',
  waiting: 'bg-violet-500',
  failed: 'bg-rose-500',
  skipped: 'bg-slate-300',
  running: 'bg-amber-500 animate-pulse',
}

export const NodeLastRun = memo(function NodeLastRun({ nodeId }: { nodeId: string }) {
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const executions = useAppStore(s => s.executions)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)
  const latest = workflowId ? executions.find(item => item.workflowId === workflowId) : undefined
  const loaded = latest ? nodeExecutions[latest.id] : undefined

  useEffect(() => {
    if (latest && !loaded) void fetchNodeExecutions(latest.id)
  }, [latest, loaded, fetchNodeExecutions])

  const record = latest ? latestStepRecord(loaded, nodeId) : undefined
  if (!record) return null
  const run = summarizeStepRun(record)
  const duration = formatRunDuration(run.durationMs)

  return (
    <div data-testid="node-last-run" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <div className="flex items-center gap-2 text-[11px] text-slate-500">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', TONE[run.tone])} />
        <span className="font-semibold text-slate-700">Last run: {run.headline}</span>
        <span className="ml-auto flex items-center gap-2 whitespace-nowrap">
          {duration && <span>{duration}</span>}
          {run.tokens !== null && <span>{run.tokens.toLocaleString('en-US')} tokens</span>}
          {run.retries > 0 && <span>{run.retries} {run.retries === 1 ? 'retry' : 'retries'}</span>}
        </span>
      </div>
      {run.detail && <p className="mt-1 text-[11px] leading-snug text-rose-700">{run.detail}</p>}
    </div>
  )
})
