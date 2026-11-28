'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Loader2, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api-client'
import { AreaHeading, EmptyState } from './office-workspace-primitives'
import { OfficeAssignedWorkPanel } from './office-assigned-work-panel'

type TriggerItem = {
  workflowId: string
  workflowName: string
  workflowStatus: string
  workflowVersion: number
  nodeId: string
  label: string
  type: string
  enabled: boolean
  eventName: string | null
  cron: string | null
  timezone: string | null
  schedule: { enabled: boolean; nextRunAt: string | null; lastRunAt: string | null } | null
  webhooks: Array<{ id: string; name: string; active: boolean; triggerCount: number; lastTriggeredAt: string | null; createdAt: string }>
}

export function OfficeTriggersWorkspace({
  onOpenWorkflow,
  canManage,
}: {
  onOpenWorkflow: (workflowId: string) => void
  canManage: boolean
}) {
  const [items, setItems] = useState<TriggerItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('all')
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const result = await api.get<{ items: TriggerItem[] }>('/api/v1/virtual-office/triggers')
      if (!result.success || !result.data) throw new Error(result.success ? 'No trigger inventory returned' : result.error)
      setItems(result.data.items)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load office triggers')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void refresh()
    const timer = window.setInterval(() => { if (active) void refresh() }, 15000)
    return () => { active = false; window.clearInterval(timer) }
  }, [refresh])

  const visible = useMemo(() => items.filter(item => filter === 'all' || item.type === filter), [items, filter])
  const counts = useMemo(() => ({
    manual: items.filter(item => item.type === 'manual_trigger').length,
    schedule: items.filter(item => item.type === 'schedule_trigger').length,
    webhook: items.filter(item => item.type === 'webhook_trigger').length,
    event: items.filter(item => item.type === 'event_trigger').length,
  }), [items])

  return (
    <section data-testid="office-triggers-workspace">
      <AreaHeading eyebrow="Event ingress & scheduling" title="Triggers"
        description="Every trigger is attached to a versioned Office workflow node. Webhook endpoint state and next schedule times come from the persisted Office runtime." 
        action={<button type="button" onClick={() => void refresh()} disabled={refreshing} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300 disabled:opacity-50"><RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}/>Refresh</button>} />
      <div className="mb-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
        {[
          ['Manual', counts.manual], ['Schedules', counts.schedule], ['Webhooks', counts.webhook], ['Events', counts.event],
        ].map(([label, count]) => <div key={String(label)} className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold tabular-nums text-white">{count}</p><p className="mt-1 text-[9px] uppercase tracking-[.12em] text-slate-500">{label}</p></div>)}
      </div>
      <div className="mb-4 rounded-xl border border-white/10 bg-[#111827] p-4">
        <OfficeAssignedWorkPanel canManage={canManage}/>
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {[
          ['all', 'All triggers'], ['manual_trigger', 'Manual'], ['schedule_trigger', 'Schedules'], ['webhook_trigger', 'Webhooks'], ['event_trigger', 'Events'],
        ].map(([value, label]) => <button key={value} type="button" onClick={() => setFilter(value)}
          aria-pressed={filter === value} className={`rounded-lg border px-3 py-1.5 text-[10px] ${filter === value ? 'border-violet-300/30 bg-violet-300/10 text-violet-100' : 'border-white/10 text-slate-400 hover:bg-white/5'}`}>{label}</button>)}
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-[10px] text-rose-200">{error}</p>}
      {loading ? <p className="py-12 text-center text-xs text-slate-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin"/>Loading trigger inventory…</p>
        : visible.length === 0 ? <EmptyState title="No matching triggers" description="Add a Manual, Schedule, Webhook or Event Trigger node in the Office Node Studio, then publish its workflow." />
        : <div className="grid gap-2 xl:grid-cols-2">
          {visible.map(item => <article key={item.workflowId + ':' + item.nodeId} className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[9px] font-semibold uppercase tracking-[.13em] text-emerald-300">{item.type.replaceAll('_', ' ')}</p>
                <h3 className="mt-1 truncate text-xs font-semibold text-white">{item.label}</h3>
                <p className="mt-1 truncate text-[10px] text-slate-500">{item.workflowName} · v{item.workflowVersion}</p>
              </div>
              <span className={`shrink-0 rounded-md px-2 py-1 text-[9px] ${item.enabled ? 'bg-emerald-400/10 text-emerald-300' : 'bg-slate-700/60 text-slate-400'}`}>{item.enabled ? 'Enabled' : 'Inactive'}</span>
            </div>
            {item.type === 'event_trigger' && <p className="mt-3 rounded-lg bg-black/20 p-2 font-mono text-[10px] text-cyan-200">{item.eventName || 'Event name not configured'}</p>}
            {item.type === 'schedule_trigger' && <div className="mt-3 rounded-lg bg-black/20 p-2 text-[10px] text-slate-300">
              <p className="font-mono text-cyan-200">{item.cron || 'Cron not configured'}</p>
              <p className="mt-1 text-slate-500">{item.timezone || 'UTC'} · Next: {item.schedule?.nextRunAt ? new Date(item.schedule.nextRunAt).toLocaleString() : 'not scheduled'}</p>
            </div>}
            {item.type === 'webhook_trigger' && <div className="mt-3 space-y-1">
              {item.webhooks.length === 0 ? <p className="rounded-lg bg-black/20 p-2 text-[10px] text-slate-500">No endpoint is bound to this trigger node yet.</p> : item.webhooks.map(hook => <div key={hook.id} className="flex items-center justify-between gap-2 rounded-lg bg-black/20 p-2 text-[10px]">
                <span className="min-w-0 truncate text-slate-200">{hook.name}</span><span className="shrink-0 text-slate-500">{hook.triggerCount.toLocaleString()} deliveries</span><span className={hook.active ? 'text-emerald-300' : 'text-slate-500'}>{hook.active ? 'Active' : 'Paused'}</span>
              </div>)}
              <p className="text-[9px] text-slate-600">Endpoint secrets are never returned in the inventory.</p>
            </div>}
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/5 pt-3">
              <span className="font-mono text-[8px] text-slate-600">{item.nodeId}</span>
              <button type="button" onClick={() => onOpenWorkflow(item.workflowId)} className="inline-flex items-center gap-1 text-[10px] font-semibold text-violet-300 hover:text-violet-200">Open workflow <ArrowUpRight className="h-3 w-3"/></button>
            </div>
          </article>)}
        </div>}
    </section>
  )
}
