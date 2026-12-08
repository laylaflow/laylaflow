'use client'

/**
 * "Last run" block at the top of a step's panel: what this one step did in the workflow's most recent run, from the
 * records the run actually wrote. Tokens appear only when the provider reported them; cost is never guessed.
 */

import { memo, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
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
  const fetchExecutions = useAppStore(s => s.fetchExecutions)
  const selectExecution = useAppStore(s => s.selectExecution)
  const [confirming, setConfirming] = useState(false)
  const [starting, setStarting] = useState(false)
  const latest = workflowId ? executions.find(item => item.workflowId === workflowId) : undefined
  const loaded = latest ? nodeExecutions[latest.id] : undefined

  useEffect(() => {
    if (latest && !loaded) void fetchNodeExecutions(latest.id)
  }, [latest, loaded, fetchNodeExecutions])

  const record = latest ? latestStepRecord(loaded, nodeId) : undefined
  if (!record || !latest) return null
  // The server replays finished runs (failed, timed-out or successful) from a chosen step.
  const canRunFromHere = latest.status === 'failed' || latest.status === 'timeout' || latest.status === 'completed'

  const runFromHere = async () => {
    setStarting(true)
    try {
      const response = await api.post<{ executionId: string }>(
        `/api/v1/executions/${encodeURIComponent(latest.id)}/replay-step`,
        { fromNodeId: nodeId, confirmSideEffects: true },
      )
      if (!response.success) throw new Error(response.error || 'Could not start the run')
      const newId = response.data?.executionId
      if (!newId) throw new Error('The run did not start')
      await fetchExecutions(latest.workflowId)
      selectExecution(newId)
      await fetchNodeExecutions(newId)
      toast.success('Started a new run from this step')
      setConfirming(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not start the run')
    } finally {
      setStarting(false)
    }
  }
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
      {canRunFromHere && !confirming && (
        <button type="button" data-testid="node-run-from-here" onClick={() => setConfirming(true)} className="mt-2 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50">
          Run again from this step
        </button>
      )}
      {canRunFromHere && confirming && (
        <div data-testid="node-run-from-here-confirm" className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
          <p>Steps before this one keep their saved results and do not run again. This step and everything after it run again using the workflow as saved now, which can repeat actions such as sending messages.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={starting} onClick={() => void runFromHere()} className="rounded-md bg-teal-600 px-2 py-1 font-medium text-white hover:bg-teal-700 disabled:opacity-60">{starting ? 'Starting…' : 'Run again'}</button>
            <button type="button" disabled={starting} onClick={() => setConfirming(false)} className="rounded-md border border-slate-200 bg-white px-2 py-1 font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
})
