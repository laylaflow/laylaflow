'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ClipboardList } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { EmptyState } from './office-workspace-primitives'

export type OfficeAssignedTask = {
  id: string
  workflow_id: string
  run_id: string
  node_id: string
  assignee_user_id: string
  title: string
  description: string
  status: 'open' | 'in_progress' | 'completed' | 'cancelled'
  result: string | null
  created_at: string
  completed_at: string | null
}

export function OfficeAssignedWorkPanel({
  assigneeUserId,
  workflowId,
  canManage = false,
}: {
  assigneeUserId?: string | null
  workflowId?: string | null
  canManage?: boolean
}) {
  const [tasks, setTasks] = useState<OfficeAssignedTask[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, string>>({})
  const [refreshing, setRefreshing] = useState(false)
  const refreshGeneration = useRef(0)

  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current
    setRefreshing(true)
    try {
      const query = new URLSearchParams({ limit: '100' })
      if (assigneeUserId) query.set('assigneeUserId', assigneeUserId)
      if (workflowId) query.set('workflowId', workflowId)
      const response = await api.get<{ items: OfficeAssignedTask[] }>(`/api/v1/virtual-office/tasks?${query.toString()}`)
      if (generation !== refreshGeneration.current) return
      if (!response.success || !response.data) throw new Error(response.success ? 'No assigned work was returned' : response.error)
      setTasks(response.data.items)
      setError(null)
    } catch (cause) {
      if (generation === refreshGeneration.current) setError(cause instanceof Error ? cause.message : 'Could not load assigned office work')
    } finally {
      if (generation === refreshGeneration.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [assigneeUserId, workflowId])

  useEffect(() => {
    let active = true
    void refresh()
    const timer = window.setInterval(() => { if (active) void refresh() }, 10000)
    return () => {
      active = false
      refreshGeneration.current += 1
      window.clearInterval(timer)
    }
  }, [refresh])

  const updateTask = async (task: OfficeAssignedTask, status: 'in_progress' | 'completed' | 'cancelled') => {
    if (busyTaskId) return
    setBusyTaskId(task.id)
    try {
      const response = await api.patch<{ id: string; status: string }>(
        `/api/v1/virtual-office/tasks/${encodeURIComponent(task.id)}`,
        { status, ...(status === 'completed' ? { result: results[task.id] || '' } : {}) },
      )
      if (!response.success || !response.data) throw new Error(response.success ? 'Task update was not confirmed' : response.error)
      toast.success(status === 'in_progress' ? 'Task accepted' : status === 'completed' ? 'Task completed' : 'Task cancelled')
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update assigned task')
    } finally { setBusyTaskId(null) }
  }

  const openCount = tasks.filter(task => task.status === 'open').length
  const activeCount = tasks.filter(task => task.status === 'in_progress').length
  const doneCount = tasks.filter(task => task.status === 'completed').length

  return (
    <section data-testid="office-assigned-work-panel" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><ClipboardList className="h-3.5 w-3.5 text-orange-300"/><p className="text-[10px] font-semibold text-slate-200">Assigned work</p></div>
        <button type="button" onClick={() => void refresh()} disabled={refreshing} className="text-[9px] text-violet-300 disabled:opacity-50">{refreshing ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <div className="rounded-lg bg-white/5 p-2"><p className="text-sm font-semibold tabular-nums text-white">{openCount}</p><p className="text-[8px] text-slate-500">Open</p></div>
        <div className="rounded-lg bg-white/5 p-2"><p className="text-sm font-semibold tabular-nums text-white">{activeCount}</p><p className="text-[8px] text-slate-500">In progress</p></div>
        <div className="rounded-lg bg-white/5 p-2"><p className="text-sm font-semibold tabular-nums text-white">{doneCount}</p><p className="text-[8px] text-slate-500">Completed</p></div>
      </div>
      {error && <p role="alert" className="rounded-lg border border-rose-300/15 bg-rose-300/5 p-2 text-[9px] text-rose-200">{error}</p>}
      {loading ? <p className="py-4 text-center text-[10px] text-slate-500">Loading assigned tasks…</p>
        : tasks.length === 0 ? <EmptyState title="No assigned tasks" description="Assignment nodes create durable tasks for active organization members. Their work and completion result appear here." />
        : <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">
          {tasks.map(task => <article key={task.id} className="rounded-lg border border-white/5 bg-black/20 p-3">
            <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h4 className="text-[10px] font-semibold text-white">{task.title}</h4><p className="mt-1 text-[8px] text-slate-500">Workflow {task.workflow_id} · node {task.node_id}</p></div><span className={`shrink-0 rounded-md px-2 py-1 text-[8px] ${task.status === 'completed' ? 'bg-emerald-300/10 text-emerald-300' : task.status === 'cancelled' ? 'bg-slate-700 text-slate-400' : task.status === 'in_progress' ? 'bg-cyan-300/10 text-cyan-200' : 'bg-amber-300/10 text-amber-200'}`}>{task.status.replaceAll('_', ' ')}</span></div>
            {task.description && <p className="mt-2 whitespace-pre-wrap break-words text-[9px] leading-4 text-slate-400">{task.description}</p>}
            {task.result && <p className="mt-2 whitespace-pre-wrap break-words rounded-md bg-white/[.03] p-2 text-[9px] text-slate-300">Result: {task.result}</p>}
            {task.status !== 'completed' && task.status !== 'cancelled' && <div className="mt-3 space-y-2">
              <textarea rows={2} maxLength={8000} value={results[task.id] ?? task.result ?? ''} onChange={event => setResults(current => ({ ...current, [task.id]: event.target.value }))} placeholder="Completion note or result (optional)" className="w-full rounded-md border border-white/10 bg-slate-950 px-2 py-2 text-[9px] text-white placeholder:text-slate-600"/>
              <div className="flex flex-wrap justify-end gap-2">
                {canManage && <button type="button" onClick={() => void updateTask(task, 'cancelled')} disabled={Boolean(busyTaskId)} className="rounded-md border border-rose-300/20 px-2.5 py-1.5 text-[9px] text-rose-200 disabled:opacity-50">Cancel task</button>}
                {task.status === 'open' && <button type="button" onClick={() => void updateTask(task, 'in_progress')} disabled={Boolean(busyTaskId)} className="rounded-md border border-cyan-300/20 px-2.5 py-1.5 text-[9px] text-cyan-200 disabled:opacity-50">{busyTaskId === task.id ? 'Saving…' : 'Accept task'}</button>}
                <button type="button" onClick={() => void updateTask(task, 'completed')} disabled={Boolean(busyTaskId)} className="rounded-md bg-emerald-700 px-2.5 py-1.5 text-[9px] font-semibold text-white disabled:opacity-50">{busyTaskId === task.id ? 'Saving…' : 'Mark complete'}</button>
              </div>
            </div>}
            <p className="mt-2 font-mono text-[8px] text-slate-600">{task.id} · {new Date(task.created_at).toLocaleString()}</p>
          </article>)}
        </div>}
    </section>
  )
}

