'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  Activity, ArrowUpRight, Bot, CheckCircle2, Clock3, ClipboardList, Database,
  Loader2, Plug, RefreshCw, ShieldCheck, Webhook, Workflow, XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { HireAgentButton } from './hire-agent-button'
import type { OfficeWorkflowSummary } from './office-workflow-studio'

export type OfficeArea = 'floor' | 'dual' | 'studio' | 'triggers' | 'integrations' | 'employees' | 'activity'

export type OfficeDepartment = {
  id: string
  name: string
  description: string
  color: string
  sortOrder: number
  status: 'active' | 'archived' | string
  createdAt: string
  updatedAt: string
}

export function OfficeDepartmentsPanel({
  departments,
  desks,
  agentDesks,
  canManage,
  selectedDepartmentId,
  onSelectDepartment,
  onChanged,
}: {
  departments: OfficeDepartment[]
  desks: Array<{ departmentId: string | null }>
  agentDesks: Array<{ departmentId: string | null }>
  canManage: boolean
  selectedDepartmentId: string | null
  onSelectDepartment: (departmentId: string | null) => void
  onChanged: () => Promise<void>
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [color, setColor] = useState('#8b5cf6')
  const [saving, setSaving] = useState(false)
  const [busyDepartmentId, setBusyDepartmentId] = useState<string | null>(null)

  const createDepartment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManage || saving || !name.trim()) return
    setSaving(true)
    try {
      const result = await api.post<OfficeDepartment>('/api/v1/virtual-office/departments', {
        name: name.trim(), description: description.trim(), color,
        sortOrder: departments.length,
      })
      if (!result.success || !result.data) throw new Error(result.success ? 'Department was not returned' : result.error)
      setName('')
      setDescription('')
      toast.success('Office department created')
      await onChanged()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not create office department')
    } finally { setSaving(false) }
  }

  const changeStatus = async (department: OfficeDepartment) => {
    if (!canManage || busyDepartmentId) return
    setBusyDepartmentId(department.id)
    try {
      const nextStatus = department.status === 'active' ? 'archived' : 'active'
      const result = await api.patch<OfficeDepartment>(
        `/api/v1/virtual-office/departments/${encodeURIComponent(department.id)}`,
        { status: nextStatus },
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Department update was not returned' : result.error)
      toast.success(nextStatus === 'active' ? 'Department restored' : 'Department archived')
      await onChanged()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update department')
    } finally { setBusyDepartmentId(null) }
  }

  const activeDepartments = departments.filter(item => item.status === 'active')
  return (
    <section data-testid="office-departments" className="mb-5 rounded-2xl border border-white/10 bg-[#101a2a] p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-violet-300">Organization structure</p><h3 className="mt-1 text-xs font-semibold text-white">Departments</h3><p className="mt-1 text-[9px] text-slate-500">Departments group human and AI workstations. An AI workstation inherits the department of the member who launched it.</p></div>
        <span className="rounded-md bg-white/5 px-2 py-1 text-[9px] text-slate-400">{activeDepartments.length} active</span>
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter office floor by department">
        <button type="button" onClick={() => onSelectDepartment(null)} aria-pressed={selectedDepartmentId === null}
          className={`rounded-lg border px-2.5 py-1.5 text-[9px] ${selectedDepartmentId === null ? 'border-violet-300/30 bg-violet-300/10 text-violet-100' : 'border-white/10 text-slate-400'}`}>All departments</button>
        {activeDepartments.map(department => <button key={department.id} type="button" onClick={() => onSelectDepartment(department.id)} aria-pressed={selectedDepartmentId === department.id}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[9px] ${selectedDepartmentId === department.id ? 'border-violet-300/30 bg-violet-300/10 text-violet-100' : 'border-white/10 text-slate-400'}`}>
          <span className="h-1.5 w-1.5 rounded-full" style={{backgroundColor:department.color}}/>{department.name}
        </button>)}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {departments.map(department => {
          const humanCount = desks.filter(desk => desk.departmentId === department.id).length
          const agentCount = agentDesks.filter(desk => desk.departmentId === department.id).length
          const archived = department.status !== 'active'
          return <article key={department.id} className="rounded-xl border border-white/5 bg-black/20 p-3">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: department.color }}/>
              <div className="min-w-0 flex-1"><h4 className="truncate text-[10px] font-semibold text-white">{department.name}</h4><p className="mt-1 line-clamp-2 text-[9px] text-slate-500">{department.description || 'No department description'}</p></div>
              <span className={archived ? 'text-[8px] text-slate-500' : 'text-[8px] text-emerald-300'}>{archived ? 'Archived' : 'Active'}</span>
            </div>
            <div className="mt-3 flex items-center gap-3 border-t border-white/5 pt-2 text-[9px] text-slate-500"><span>{humanCount} people</span><span>{agentCount} AI desks</span></div>
            {canManage && <button type="button" disabled={Boolean(busyDepartmentId)} onClick={() => void changeStatus(department)} className="mt-2 rounded-md border border-white/10 px-2 py-1 text-[8px] text-slate-400 disabled:opacity-50">{busyDepartmentId === department.id ? 'Saving…' : archived ? 'Restore' : 'Archive'}</button>}
          </article>
        })}
        {departments.length === 0 && <p className="rounded-xl border border-dashed border-white/10 p-4 text-[10px] text-slate-500">No departments yet. Create departments such as Sales, Operations, Support or Studio to organize desks on the floor.</p>}
      </div>
      {canManage && <form onSubmit={createDepartment} className="mt-3 grid gap-2 rounded-xl border border-violet-300/10 bg-violet-300/[.03] p-3 sm:grid-cols-[1fr_1fr_110px_auto]">
        <label className="text-[9px] text-slate-400">Department name<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="Sales" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-2.5 py-2 text-[10px] text-white"/></label>
        <label className="text-[9px] text-slate-400">Description<input maxLength={500} value={description} onChange={event => setDescription(event.target.value)} placeholder="Customer acquisition and revenue" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-2.5 py-2 text-[10px] text-white"/></label>
        <label className="text-[9px] text-slate-400">Department color<input type="color" value={color} onChange={event => setColor(event.target.value)} className="mt-1 h-[34px] w-full rounded-lg border border-white/10 bg-slate-950 p-1"/></label>
        <button type="submit" disabled={saving || !name.trim()} className="self-end rounded-lg bg-violet-600 px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-50">{saving ? 'Creating…' : 'Add department'}</button>
      </form>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[8px] text-slate-600"><span>{desks.filter(desk => !desk.departmentId).length} people and {agentDesks.filter(desk => !desk.departmentId).length} AI desks unassigned</span><span>Archiving preserves existing desk assignments and history</span></div>
    </section>
  )
}


const NAV_ITEMS: Array<{ id: OfficeArea; label: string; description: string; icon: typeof Workflow }> = [
  { id: 'floor', label: 'Office Floor', description: 'People, AI desks and presence', icon: Activity },
  { id: 'dual', label: 'Dual-View Engine', description: 'One workflow, office + node views', icon: Workflow },
  { id: 'studio', label: 'Office Node Studio', description: 'Build and publish office flows', icon: Workflow },
  { id: 'triggers', label: 'Triggers', description: 'Schedules, events and webhooks', icon: Webhook },
  { id: 'integrations', label: 'HTTP & Integrations', description: 'API requests and saved connections', icon: Plug },
  { id: 'employees', label: 'AI Employees', description: 'Roles, instructions and permissions', icon: Bot },
  { id: 'activity', label: 'Office Activity', description: 'Runs, approvals and outcomes', icon: Clock3 },
]

export function OfficeWorkspaceSidebar({
  active,
  onSelect,
  counts,
}: {
  active: OfficeArea
  onSelect: (area: OfficeArea) => void
  counts: { workflows: number; triggers: number; agents: number; running: number; approvals: number }
}) {
  return (
    <aside aria-label="Virtual Office workspaces" data-testid="office-workspace-sidebar"
      className="flex w-full shrink-0 flex-col gap-1 border-b border-white/10 bg-[#0c1424] p-3 lg:sticky lg:top-0 lg:h-[calc(100vh-73px)] lg:w-[248px] lg:border-b-0 lg:border-r">
      <div className="mb-3 px-2 pt-2">
        <p className="text-[9px] font-semibold uppercase tracking-[.2em] text-violet-300">Headquarters</p>
        <h2 className="mt-1 text-sm font-semibold text-white">Office Workspace</h2>
        <p className="mt-1 text-[10px] leading-4 text-slate-500">Independent from the main workflow canvas</p>
      </div>
      <nav className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:flex lg:flex-col" aria-label="Office areas">
        {NAV_ITEMS.map(item => {
          const Icon = item.icon
          const activeItem = active === item.id
          const count = item.id === 'studio' ? counts.workflows
            : item.id === 'triggers' ? counts.triggers
              : item.id === 'employees' ? counts.agents
                : item.id === 'activity' ? counts.running + counts.approvals
                  : null
          return (
            <button key={item.id} type="button" onClick={() => onSelect(item.id)} aria-current={activeItem ? 'page' : undefined}
              className={`group flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2.5 text-left transition ${activeItem ? 'border-violet-300/30 bg-violet-300/10 text-white' : 'border-transparent text-slate-400 hover:border-white/10 hover:bg-white/[.04] hover:text-slate-200'}`}>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${activeItem ? 'bg-violet-400/15 text-violet-200' : 'bg-white/[.04] text-slate-500 group-hover:text-slate-200'}`}>
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11px] font-semibold">{item.label}</span>
                <span className="hidden truncate text-[9px] text-slate-500 lg:block">{item.description}</span>
              </span>
              {count !== null && <span className="rounded-md bg-black/20 px-1.5 py-0.5 text-[9px] tabular-nums text-slate-400">{count}</span>}
            </button>
          )
        })}
      </nav>
      <div className="mt-auto hidden rounded-xl border border-white/5 bg-white/[.025] p-3 lg:block">
        <p className="text-[9px] font-semibold uppercase tracking-[.14em] text-slate-500">Office runtime</p>
        <p className="mt-1 text-[10px] leading-4 text-slate-400">Versions, triggers, credentials and execution history are stored in the independent Office domain.</p>
      </div>
    </aside>
  )
}

function AreaHeading({ eyebrow, title, description, action }: {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-[9px] font-semibold uppercase tracking-[.18em] text-cyan-300">{eyebrow}</p>
        <h2 className="mt-1 text-lg font-semibold text-white">{title}</h2>
        <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">{description}</p>
      </div>
      {action}
    </div>
  )
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="rounded-xl border border-dashed border-white/10 bg-black/10 px-5 py-8 text-center">
      <p className="text-xs font-semibold text-slate-300">{title}</p>
      <p className="mx-auto mt-1 max-w-lg text-[10px] leading-4 text-slate-500">{description}</p>
    </div>
  )
}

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

type OfficeProject = { id: string; name: string }
type OfficeCredential = { id: string; project_id: string; integration_id: string; name: string; auth_type: string; is_valid: boolean; last_tested_at?: string | null }
type IntegrationManifest = { id: string; name: string; description?: string; authTypes?: string[] }

export function OfficeIntegrationsWorkspace({
  workflows,
  onOpenWorkflow,
}: {
  workflows: OfficeWorkflowSummary[]
  onOpenWorkflow: (workflowId: string) => void
}) {
  const [projects, setProjects] = useState<OfficeProject[]>([])
  const [credentials, setCredentials] = useState<OfficeCredential[]>([])
  const [integrations, setIntegrations] = useState<IntegrationManifest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // `load` only sets state after its awaits, so it is safe to call during
  // the mount effect. `refresh` wraps it with a synchronous spinner flip for
  // the manual Refresh button (user-event context, outside effects).
  const load = useCallback(async () => {
    const [projectResult, credentialResult, integrationResult] = await Promise.allSettled([
      api.get<{ data: OfficeProject[] }>('/api/v1/projects?pageSize=100'),
      api.get<{ data: OfficeCredential[] }>('/api/v1/credentials?pageSize=100'),
      api.get<IntegrationManifest[]>('/api/v1/integrations'),
    ])
    const errors: string[] = []
    if (projectResult.status === 'fulfilled' && projectResult.value.success && projectResult.value.data) setProjects(projectResult.value.data.data || [])
    else errors.push('projects')
    if (credentialResult.status === 'fulfilled' && credentialResult.value.success && credentialResult.value.data) setCredentials(credentialResult.value.data.data || [])
    else errors.push('credentials')
    if (integrationResult.status === 'fulfilled' && integrationResult.value.success && integrationResult.value.data) setIntegrations(integrationResult.value.data)
    else errors.push('integration catalog')
    setError(errors.length ? `Could not load ${errors.join(', ')}.` : null)
    setLoading(false)
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    await load()
  }, [load])

  // One-shot mount fetch. Every setState inside `load` runs after
  // `Promise.allSettled` resolves — there is no synchronous cascading
  // render — but the rule cannot trace across the await boundary.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load() }, [load])

  const httpNodes = useMemo(() => workflows.flatMap(workflow => workflow.definition.nodes
    .filter(node => node.type === 'http_request')
    .map(node => ({
      workflowId: workflow.id, workflowName: workflow.name, workflowStatus: workflow.status,
      nodeId: node.id, label: node.label,
      method: typeof node.config.method === 'string' ? node.config.method.toUpperCase() : 'GET',
      url: typeof node.config.url === 'string' ? node.config.url : 'URL not configured',
      credentialId: typeof node.config.credentialId === 'string' ? node.config.credentialId : null,
      projectId: typeof node.config.projectId === 'string' ? node.config.projectId : null,
    }))), [workflows])

  const credentialById = useMemo(() => new Map(credentials.map(item => [item.id, item])), [credentials])

  return (
    <section data-testid="office-integrations-workspace">
      <AreaHeading eyebrow="Connection layer" title="HTTP & Integrations"
        description="Office HTTP nodes use organization-owned projects and encrypted saved credentials. This inventory shows credential metadata only; secret values never leave the credential vault."
        action={<button type="button" onClick={() => void refresh()} className="rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300">Refresh connections</button>} />
      {error && <p role="status" className="mb-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-[10px] text-amber-200">{error}</p>}
      <div className="mb-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{integrations.length}</p><p className="text-[9px] text-slate-500">Available connectors</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{projects.length}</p><p className="text-[9px] text-slate-500">Projects</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{credentials.filter(item => item.is_valid).length}</p><p className="text-[9px] text-slate-500">Valid saved credentials</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{httpNodes.length}</p><p className="text-[9px] text-slate-500">Office HTTP nodes</p></div>
      </div>
      <div className="grid gap-4 2xl:grid-cols-[1.2fr_.8fr]">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-semibold text-white">Office HTTP requests</h3><span className="text-[9px] text-slate-500">Independent node registry</span></div>
          {loading ? <p className="text-[10px] text-slate-500">Loading HTTP configuration…</p> : httpNodes.length === 0 ? <EmptyState title="No HTTP nodes configured" description="Add an HTTP Request node in Office Node Studio to connect an API. Configure method, destination, timeout and a saved credential reference." /> :
            <div className="space-y-2">{httpNodes.map(node => {
              const credential = node.credentialId ? credentialById.get(node.credentialId) : null
              return <article key={node.workflowId + ':' + node.nodeId} className="rounded-lg border border-white/5 bg-black/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] font-semibold text-white">{node.label}</span><span className={node.workflowStatus === 'active' ? 'text-[9px] text-emerald-300' : 'text-[9px] text-slate-500'}>{node.workflowStatus}</span></div>
                <p className="mt-1 break-all font-mono text-[9px] text-cyan-200">{node.method} · {node.url}</p>
                <p className="mt-1 text-[9px] text-slate-500">{credential ? `Credential: ${credential.name} · ${credential.auth_type}` : node.credentialId ? 'Credential reference unavailable' : 'No credential attached'}{node.projectId ? ` · Project ${projects.find(project => project.id === node.projectId)?.name || node.projectId}` : ''}</p>
                <button type="button" onClick={() => onOpenWorkflow(node.workflowId)} className="mt-2 text-[9px] font-semibold text-violet-300">Edit in Office Node Studio →</button>
              </article>
            })}</div>}
        </div>
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <h3 className="mb-3 text-xs font-semibold text-white">Saved connections</h3>
            {loading ? <p className="text-[10px] text-slate-500">Loading credentials…</p> : credentials.length === 0 ? <EmptyState title="No saved credentials" description="Create an integration credential under its organization project, then select that credential in an Office HTTP node." /> :
              <div className="max-h-80 space-y-2 overflow-y-auto">{credentials.map(item => <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-white/5 bg-black/20 p-2">
                <div className="min-w-0"><p className="truncate text-[10px] font-medium text-slate-200">{item.name}</p><p className="text-[9px] text-slate-500">{item.integration_id} · {item.auth_type}</p></div>
                <span className={item.is_valid ? 'shrink-0 text-[9px] text-emerald-300' : 'shrink-0 text-[9px] text-amber-300'}>{item.is_valid ? 'Valid' : 'Needs test'}</span>
              </div>)}</div>}
          </div>
          <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <h3 className="mb-2 text-xs font-semibold text-white">Connector catalog</h3>
            <p className="mb-3 text-[9px] text-slate-500">LaylaFlow connectors available to the organization.</p>
            {loading ? <p className="text-[10px] text-slate-500">Loading catalog…</p> : <div className="max-h-72 space-y-1.5 overflow-y-auto">{integrations.slice(0, 60).map(item => <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-black/20 px-2.5 py-2">
              <div className="min-w-0"><p className="truncate text-[10px] text-slate-200">{item.name}</p><p className="text-[8px] text-slate-600">{item.id}</p></div><span className="text-[8px] text-slate-500">{item.authTypes?.join(' · ') || 'Connect'}</span>
            </div>)}</div>}
          </div>
        </div>
      </div>
    </section>
  )
}

type OfficeRole = {
  id: string
  name: string
  roleType: string
  avatar: string
  systemPromptTemplate: string
  knowledgeBaseIds: string[]
  toolPermissions: Record<string, string>
  escalationRules: Record<string, unknown>
  departmentId: string | null
  managerRoleId: string | null
  status: string
  updatedAt: string
}
type OfficeKnowledgeProject = { id: string; name: string }

type RoleDraft = {
  name: string
  roleType: string
  avatar: string
  systemPromptTemplate: string
  knowledgeBaseIds: string[]
  toolPermissionsJson: string
  escalationRulesJson: string
  departmentId: string
  managerRoleId: string
}

const blankRoleDraft = (): RoleDraft => ({
  name: '', roleType: 'custom', avatar: '🤖', systemPromptTemplate: '',
  knowledgeBaseIds: [],
  toolPermissionsJson: JSON.stringify({}, null, 2),
  escalationRulesJson: JSON.stringify({ notifyVia: ['in_app'], timeoutHours: 24, onTimeout: 'pause_and_remind' }, null, 2),
  departmentId: '', managerRoleId: '',
})

export function OfficeEmployeesWorkspace({
  canManage,
  onRunStateChange,
}: {
  canManage: boolean
  onRunStateChange?: (running: boolean) => void
}) {
  const [roles, setRoles] = useState<OfficeRole[]>([])
  const [projects, setProjects] = useState<OfficeKnowledgeProject[]>([])
  const [departments, setDepartments] = useState<OfficeDepartment[]>([])
  const [departmentsError, setDepartmentsError] = useState<string | null>(null)
  const [projectsError, setProjectsError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<RoleDraft>(blankRoleDraft)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const result = await api.get<OfficeRole[]>('/api/v1/office-agent-roles')
      if (!result.success || !result.data) throw new Error(result.success ? 'No AI employee roles returned' : result.error)
      setRoles(result.data)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load AI employees')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    let active = true
    void api.get<{ items: OfficeDepartment[] }>('/api/v1/virtual-office/departments').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No office departments returned' : result.error)
      setDepartments(result.data.items.filter(item => item.status === 'active'))
      setDepartmentsError(null)
    }).catch(cause => {
      if (active) setDepartmentsError(cause instanceof Error ? cause.message : 'Could not load office departments')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void api.get<{ data: OfficeKnowledgeProject[] }>('/api/v1/projects?pageSize=100').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No organization projects returned' : result.error)
      setProjects(result.data.data || [])
      setProjectsError(null)
    }).catch(cause => {
      if (active) setProjectsError(cause instanceof Error ? cause.message : 'Could not load knowledge projects')
    })
    return () => { active = false }
  }, [])

  const roleById = useMemo(() => new Map<string, OfficeRole>(roles.map(role => [role.id, role])), [roles])
  const departmentById = useMemo(() => new Map<string, OfficeDepartment>(departments.map(department => [department.id, department])), [departments])
  const descendantRoleIds = useMemo(() => {
    const descendants = new Set<string>()
    if (!editingId) return descendants
    const childrenByManager = new Map<string, string[]>()
    for (const role of roles) {
      if (!role.managerRoleId) continue
      const children = childrenByManager.get(role.managerRoleId) ?? []
      children.push(role.id)
      childrenByManager.set(role.managerRoleId, children)
    }
    const pending = [...(childrenByManager.get(editingId) ?? [])]
    while (pending.length > 0) {
      const childId = pending.pop()!
      if (descendants.has(childId)) continue
      descendants.add(childId)
      pending.push(...(childrenByManager.get(childId) ?? []))
    }
    return descendants
  }, [roles, editingId])
  const selectableManagers = roles.filter(role => role.id !== editingId && !descendantRoleIds.has(role.id))

  const startCreate = () => { setEditingId(null); setDraft(blankRoleDraft()); setEditorOpen(true) }
  const startEdit = (role: OfficeRole) => {
    setEditingId(role.id)
    setDraft({
      name: role.name, roleType: role.roleType, avatar: role.avatar,
      systemPromptTemplate: role.systemPromptTemplate,
      knowledgeBaseIds: [...(role.knowledgeBaseIds || [])],
      toolPermissionsJson: JSON.stringify(role.toolPermissions || {}, null, 2),
      escalationRulesJson: JSON.stringify(role.escalationRules || {}, null, 2),
      departmentId: role.departmentId || '', managerRoleId: role.managerRoleId || '',
    })
    setEditorOpen(true)
  }

  const saveRole = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManage || saving) return
    let toolPermissions: Record<string, string>
    try {
      const parsed: unknown = JSON.parse(draft.toolPermissionsJson)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Tool permissions must be a JSON object')
      toolPermissions = parsed as Record<string, string>
      const invalid = Object.entries(toolPermissions).find(([, permission]) => !['autonomous', 'require_approval', 'forbidden'].includes(permission))
      if (invalid) throw new Error(`Invalid permission for "${invalid[0]}". Use autonomous, require_approval or forbidden.`)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Invalid tool permission matrix')
      return
    }
    let escalationRules: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(draft.escalationRulesJson)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Escalation rules must be a JSON object')
      escalationRules = parsed as Record<string, unknown>
      const notifyVia = escalationRules.notifyVia
      if (notifyVia !== undefined && (!Array.isArray(notifyVia) || notifyVia.length > 5 || notifyVia.some(item => typeof item !== 'string' || item.length > 50))) {
        throw new Error('notifyVia must be an array of up to 5 channel names')
      }
      const timeoutHours = escalationRules.timeoutHours
      if (timeoutHours !== undefined && (!Number.isInteger(timeoutHours) || Number(timeoutHours) < 1 || Number(timeoutHours) > 168)) {
        throw new Error('timeoutHours must be a whole number between 1 and 168')
      }
      const onTimeout = escalationRules.onTimeout
      if (onTimeout !== undefined && !['pause_and_remind', 'auto_fail'].includes(String(onTimeout))) {
        throw new Error('onTimeout must be pause_and_remind or auto_fail')
      }
      if (draft.knowledgeBaseIds.length > 50) throw new Error('Select no more than 50 knowledge sources')
      const availableProjects = new Set(projects.map(project => project.id))
      if (draft.knowledgeBaseIds.some(id => !availableProjects.has(id))) throw new Error('A selected knowledge source is not available in this organization')
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Invalid escalation rules')
      return
    }
    setSaving(true)
    try {
      const payload = {
        name: draft.name.trim(), roleType: draft.roleType.trim() || 'custom',
        avatar: draft.avatar, systemPromptTemplate: draft.systemPromptTemplate,
        knowledgeBaseIds: draft.knowledgeBaseIds,
        toolPermissions,
        escalationRules,
        departmentId: draft.departmentId || null,
        managerRoleId: draft.managerRoleId || null,
      }
      const result = editingId
        ? await api.patch<OfficeRole>(`/api/v1/office-agent-roles/${encodeURIComponent(editingId)}`, payload)
        : await api.post<OfficeRole>('/api/v1/office-agent-roles', payload)
      if (!result.success || !result.data) throw new Error(result.success ? 'The AI employee was not saved' : result.error)
      toast.success(editingId ? 'AI employee updated' : 'AI employee created')
      setEditorOpen(false)
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not save AI employee')
    } finally { setSaving(false) }
  }

  const deleteRole = async (role: OfficeRole) => {
    if (!canManage || deletingId) return
    setDeletingId(role.id)
    try {
      const result = await api.delete(`/api/v1/office-agent-roles/${encodeURIComponent(role.id)}`)
      if (!result.success) throw new Error(result.error)
      toast.success(`Deleted ${role.name}`)
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not delete AI employee')
    } finally { setDeletingId(null) }
  }

  return (
    <section data-testid="office-ai-employees-workspace">
      <AreaHeading eyebrow="People & delegated intelligence" title="AI Employees"
        description="Create specialist employee roles, define their instructions and tool permission matrix, then hire them into real runs. Roles and permission settings are persisted per organization."
        action={<div className="flex flex-wrap gap-2"><HireAgentButton onRunStateChange={onRunStateChange}/>{canManage && <button type="button" onClick={startCreate} className="rounded-lg border border-violet-300/30 bg-violet-300/10 px-3 py-2 text-[10px] font-semibold text-violet-100">Create AI employee</button>}</div>} />
      {error && <p role="alert" className="mb-3 rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-[10px] text-rose-200">{error}</p>}
      {loading ? <p className="py-10 text-center text-xs text-slate-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin"/>Loading AI employee roles…</p>
        : roles.length === 0 ? <EmptyState title="No AI employees configured" description="Install a starter office pack with Hire Agent or create a specialist role with its own operating instructions and tool permissions." />
        : <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {roles.map(role => <article key={role.id} className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-300/10 text-xl">{role.avatar || '🤖'}</span>
              <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-semibold text-white">{role.name}</h3><p className="mt-1 text-[10px] capitalize text-slate-500">{role.roleType.replaceAll('_', ' ')}</p></div>
              <span className="rounded-md bg-emerald-300/10 px-2 py-1 text-[9px] text-emerald-300">Active</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[9px]">
              <span className="rounded-md border border-white/5 bg-black/20 px-2 py-1 text-slate-400">{role.departmentId ? departmentById.get(role.departmentId)?.name || 'Department unavailable' : 'Unassigned department'}</span>
              <span className="rounded-md border border-white/5 bg-black/20 px-2 py-1 text-slate-400">{role.managerRoleId ? `Reports to ${roleById.get(role.managerRoleId)?.name || 'unavailable manager'}` : 'Reports to office owner'}</span>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-1.5">
              {(['autonomous', 'require_approval', 'forbidden'] as const).map(permission => <div key={permission} className="rounded-lg bg-black/20 p-2 text-center"><p className="text-sm font-semibold tabular-nums text-white">{Object.values(role.toolPermissions || {}).filter(value => value === permission).length}</p><p className="mt-1 text-[8px] text-slate-500">{permission.replace('_', ' ')}</p></div>)}
            </div>
            <p className="mt-3 line-clamp-3 min-h-10 text-[10px] leading-4 text-slate-400">{role.systemPromptTemplate || 'Using the standard Virtual Office operating instructions.'}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[9px] text-slate-500">
              <span className="rounded-md bg-black/20 px-2 py-1">{role.knowledgeBaseIds.length} knowledge sources</span>
              <span className="rounded-md bg-black/20 px-2 py-1">{Array.isArray(role.escalationRules.notifyVia) ? role.escalationRules.notifyVia.length : 0} escalation channels</span>
              {typeof role.escalationRules.timeoutHours === 'number' && <span className="rounded-md bg-black/20 px-2 py-1">{role.escalationRules.timeoutHours}h timeout</span>}
              {typeof role.escalationRules.onTimeout === 'string' && <span className="rounded-md bg-black/20 px-2 py-1">{role.escalationRules.onTimeout.replaceAll('_', ' ')}</span>}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-white/5 pt-3">
              <span className="text-[8px] text-slate-600">Updated {new Date(role.updatedAt).toLocaleDateString()}</span>
              {canManage && <div className="flex gap-2"><button type="button" onClick={() => startEdit(role)} className="rounded-md border border-white/10 px-2.5 py-1.5 text-[9px] text-slate-300">Configure</button><button type="button" onClick={() => void deleteRole(role)} disabled={Boolean(deletingId)} className="rounded-md border border-rose-300/15 px-2.5 py-1.5 text-[9px] text-rose-300 disabled:opacity-50">{deletingId === role.id ? 'Deleting…' : 'Delete'}</button></div>}
            </div>
          </article>)}
        </div>}
      {editorOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="office-role-editor-title">
        <form onSubmit={saveRole} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-white/10 bg-[#101a2a] p-5 shadow-2xl">
          <div className="mb-4 flex items-start justify-between gap-3"><div><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-violet-300">Employee setup</p><h3 id="office-role-editor-title" className="mt-1 text-base font-semibold text-white">{editingId ? 'Configure AI employee' : 'Create AI employee'}</h3></div><button type="button" onClick={() => setEditorOpen(false)} aria-label="Close editor" className="rounded-md border border-white/10 p-1.5 text-slate-400"><XCircle className="h-4 w-4"/></button></div>
          <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
            <label className="text-[10px] text-slate-400">Employee name<input required maxLength={120} value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white"/></label>
            <label className="text-[10px] text-slate-400">Avatar<input maxLength={200} value={draft.avatar} onChange={event => setDraft(current => ({ ...current, avatar: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white"/></label>
          </div>
          <label className="mt-3 block text-[10px] text-slate-400">Role type<input maxLength={60} value={draft.roleType} onChange={event => setDraft(current => ({ ...current, roleType: event.target.value }))} placeholder="sales, support, operations…" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white"/></label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-[10px] text-slate-400">Department
              <select value={draft.departmentId} disabled={saving} onChange={event => setDraft(current => ({ ...current, departmentId: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white">
                <option value="">Unassigned</option>
                {departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}
              </select>
            </label>
            <label className="text-[10px] text-slate-400">Reports to
              <select value={draft.managerRoleId} disabled={saving} onChange={event => setDraft(current => ({ ...current, managerRoleId: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white">
                <option value="">Office owner / executive</option>
                {selectableManagers.map(manager => <option key={manager.id} value={manager.id}>{manager.name} · {manager.roleType}</option>)}
              </select>
            </label>
          </div>
          {departmentsError && <p role="status" className="mt-2 text-[9px] text-amber-300">Departments could not be loaded: {departmentsError}</p>}
          <p className="mt-1 text-[9px] leading-4 text-slate-500">Reporting lines are organization-scoped. A role cannot report to itself or one of its own descendants.</p>
          <label className="mt-3 block text-[10px] text-slate-400">Operating instructions<textarea maxLength={10000} rows={7} value={draft.systemPromptTemplate} onChange={event => setDraft(current => ({ ...current, systemPromptTemplate: event.target.value }))} placeholder="Define this employee's responsibilities, boundaries and escalation rules…" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-[10px] leading-4 text-white"/></label>
          <div className="mt-3 rounded-xl border border-white/10 bg-black/15 p-3">
            <div className="mb-2 flex items-center justify-between gap-2"><div><p className="text-[10px] font-semibold text-slate-200">Knowledge sources</p><p className="mt-1 text-[9px] text-slate-500">Select organization projects whose knowledge may be injected into this employee's instructions.</p></div><span className="text-[9px] tabular-nums text-slate-500">{draft.knowledgeBaseIds.length}/50</span></div>
            {projectsError && <p role="status" className="mb-2 text-[9px] text-rose-300">{projectsError}</p>}
            {projects.length === 0 ? <p className="text-[9px] text-slate-500">No projects available. Create a project and add its knowledge sources before linking them to this role.</p> :
              <div className="max-h-36 space-y-1 overflow-y-auto">{projects.map(project => <label key={project.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[9px] text-slate-300 hover:bg-white/[.03]">
                <input type="checkbox" checked={draft.knowledgeBaseIds.includes(project.id)} onChange={event => setDraft(current => ({ ...current, knowledgeBaseIds: event.target.checked ? [...current.knowledgeBaseIds, project.id] : current.knowledgeBaseIds.filter(id => id !== project.id) }))} disabled={saving || (!draft.knowledgeBaseIds.includes(project.id) && draft.knowledgeBaseIds.length >= 50)} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                <span className="font-mono text-[8px] text-slate-600">{project.id.slice(0, 8)}</span>
              </label>)}</div>}
          </div>
          <label className="mt-3 block text-[10px] text-slate-400">Tool permission matrix (JSON)<textarea rows={6} value={draft.toolPermissionsJson} onChange={event => setDraft(current => ({ ...current, toolPermissionsJson: event.target.value }))} spellCheck={false} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-[10px] leading-4 text-white"/></label>
          <p className="mt-1 text-[9px] leading-4 text-slate-500">Permission values: autonomous, require_approval or forbidden. Unknown tools default to require_approval in the agent runtime.</p>
          <label className="mt-3 block text-[10px] text-slate-400">Escalation policy (JSON)<textarea rows={5} value={draft.escalationRulesJson} onChange={event => setDraft(current => ({ ...current, escalationRulesJson: event.target.value }))} spellCheck={false} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-[10px] leading-4 text-white"/></label>
          <p className="mt-1 text-[9px] leading-4 text-slate-500">Supported fields: timeoutHours (1–168), onTimeout (pause_and_remind keeps the approval open and marks it overdue, auto_fail expires it so the action never runs), notifyVia (include "email" to email owners and admins when it is overdue). Approvals are never approved automatically.</p>
          <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setEditorOpen(false)} className="rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300">Cancel</button><button type="submit" disabled={saving || !draft.name.trim()} className="rounded-lg bg-violet-600 px-4 py-2 text-[10px] font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : editingId ? 'Save employee' : 'Create employee'}</button></div>
        </form>
      </div>}
    </section>
  )
}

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

type OfficeRun = {
  id: string; workflow_id: string; workflow_version: number; trigger_type: string; status: string
  current_node_id: string | null; error_code: string | null; error_message: string | null
  attempt: number; created_at: string; started_at: string | null; finished_at: string | null
}
type OfficeNotification = { id: string; workflow_id: string; run_id: string; node_id: string; title: string; message: string; severity: string; created_at: string }
type OfficeActivityEvent = { id: string; timestamp: string; kind: string; agentRunId: string; agentModel: string; summary: string; tone: string }
type RuntimeApproval = { id: string; runId: string; nodeId: string; title: string; message: string; createdAt: string; expiresAt?: string | null; workflowId: string; workflowName: string; triggerType: string }

export function OfficeActivityWorkspace({ canManage = false }: { canManage?: boolean }) {
  const [runs, setRuns] = useState<OfficeRun[]>([])
  const [notifications, setNotifications] = useState<OfficeNotification[]>([])
  const [events, setEvents] = useState<OfficeActivityEvent[]>([])
  const [approvals, setApprovals] = useState<RuntimeApproval[]>([])
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<string[]>([])
  const [actingApprovalId, setActingApprovalId] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [selectedRunDetail, setSelectedRunDetail] = useState<{ run: OfficeRun; steps: Array<{ node_id: string; node_type: string; position: number; status: string; input: unknown; output: unknown; error_code: string | null; error_message: string | null; started_at: string | null; finished_at: string | null }> } | null>(null)
  const [runDetailError, setRunDetailError] = useState<string | null>(null)
  const [runDetailLoading, setRunDetailLoading] = useState(false)
  const [runActionId, setRunActionId] = useState<string | null>(null)
  const [feedbackApprovalId, setFeedbackApprovalId] = useState<string | null>(null)
  const [feedbackText, setFeedbackText] = useState('')
  const runDetailGeneration = useRef(0)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const [runResults, approvalResult] = await Promise.all([
        Promise.allSettled([
          api.get<{ items: OfficeRun[] }>('/api/v1/virtual-office/runs?limit=100'),
          api.get<{ items: OfficeNotification[] }>('/api/v1/virtual-office/notifications?limit=100'),
          api.get<{ events: OfficeActivityEvent[] }>('/api/v1/virtual-office/activity'),
        ]),
        canManage
          ? api.get<{ items: RuntimeApproval[] }>('/api/v1/virtual-office/runtime-approvals?limit=100').then(
              result => ({ status: 'fulfilled' as const, value: result }),
              reason => ({ status: 'rejected' as const, reason }),
            )
          : Promise.resolve(null),
      ])
      const nextErrors: string[] = []
      if (runResults[0].status === 'fulfilled' && runResults[0].value.success && runResults[0].value.data) setRuns(runResults[0].value.data.items)
      else nextErrors.push('execution history')
      if (runResults[1].status === 'fulfilled' && runResults[1].value.success && runResults[1].value.data) setNotifications(runResults[1].value.data.items)
      else nextErrors.push('notifications')
      if (runResults[2].status === 'fulfilled' && runResults[2].value.success && runResults[2].value.data) setEvents(runResults[2].value.data.events)
      else nextErrors.push('agent activity')
      if (canManage && approvalResult?.status === 'fulfilled' && approvalResult.value.success && approvalResult.value.data) {
        setApprovals(approvalResult.value.data.items)
      } else if (canManage) {
        setApprovals([])
        nextErrors.push('workflow approvals')
      } else {
        setApprovals([])
      }
      setErrors(nextErrors)
    } catch (cause) {
      setErrors([cause instanceof Error ? cause.message : 'Office activity refresh failed'])
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [canManage])

  useEffect(() => {
    let active = true
    void refresh()
    const timer = window.setInterval(() => { if (active) void refresh() }, 10000)
    return () => { active = false; window.clearInterval(timer) }
  }, [refresh])

  const inspectRun = useCallback(async (runId: string) => {
    const generation = ++runDetailGeneration.current
    setSelectedRunId(runId)
    setSelectedRunDetail(null)
    setRunDetailError(null)
    setRunDetailLoading(true)
    try {
      const response = await api.get<{ run: OfficeRun; steps: Array<{ node_id: string; node_type: string; position: number; status: string; input: unknown; output: unknown; error_code: string | null; error_message: string | null; started_at: string | null; finished_at: string | null }> }>(`/api/v1/virtual-office/runs/${encodeURIComponent(runId)}`)
      if (generation !== runDetailGeneration.current) return
      if (!response.success || !response.data) throw new Error(response.success ? 'No run details were returned' : response.error)
      setSelectedRunDetail(response.data)
    } catch (cause) {
      if (generation === runDetailGeneration.current) setRunDetailError(cause instanceof Error ? cause.message : 'Could not load the run details')
    } finally {
      if (generation === runDetailGeneration.current) setRunDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedRunId) return
    void inspectRun(selectedRunId)
    const timer = window.setInterval(() => { void inspectRun(selectedRunId) }, 5000)
    return () => {
      window.clearInterval(timer)
      runDetailGeneration.current += 1
    }
  }, [selectedRunId, inspectRun])

  const actOnRun = async (runId: string, action: 'cancel' | 'retry') => {
    if (!canManage || runActionId) return
    setRunActionId(runId)
    try {
      const response = await api.post(`/api/v1/virtual-office/runs/${encodeURIComponent(runId)}/${action}`, {})
      if (!response.success) throw new Error(response.error)
      toast.success(action === 'cancel' ? 'Office run cancelled' : 'Office run retry queued')
      await refresh()
      await inspectRun(runId)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : `Could not ${action} office run`)
    } finally { setRunActionId(null) }
  }

  const resolveApproval = async (approval: RuntimeApproval, decision: 'approved' | 'rejected' | 'sent_back', feedback?: string) => {
    if (actingApprovalId) return
    setActingApprovalId(approval.id)
    try {
      const result = await api.post(`/api/v1/virtual-office/approvals/${encodeURIComponent(approval.id)}`, {
        decision,
        ...(decision === 'sent_back' ? { feedback } : {}),
      })
      if (!result.success) throw new Error(result.error)
      toast.success(decision === 'approved'
        ? 'Workflow approval granted'
        : decision === 'sent_back'
          ? 'Sent back with feedback — the AI employee will revise and resubmit'
          : 'Workflow approval rejected')
      setFeedbackApprovalId(null)
      setFeedbackText('')
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not resolve workflow approval')
    } finally { setActingApprovalId(null) }
  }

  const activeRuns = runs.filter(run => ['queued', 'running', 'waiting_approval'].includes(run.status))
  const failedRuns = runs.filter(run => ['failed', 'outcome_unknown'].includes(run.status))
  const completeRuns = runs.filter(run => run.status === 'completed')

  return (
    <section data-testid="office-activity-workspace">
      <AreaHeading eyebrow="Operational control room" title="Office Activity"
        description="A shared view of independent office workflow runs, node-level manager approvals, AI employee tool activity and durable notifications."
        action={<button type="button" onClick={() => void refresh()} disabled={refreshing} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300 disabled:opacity-50"><RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}/>Refresh</button>} />
      {errors.length > 0 && <p role="status" className="mb-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-[10px] text-amber-200">Some office activity could not be loaded: {errors.join(', ')}. Refresh to retry.</p>}
      <div className="mb-4 rounded-xl border border-white/10 bg-[#111827] p-4">
        <OfficeAssignedWorkPanel canManage={canManage}/>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{activeRuns.length}</p><p className="text-[9px] text-slate-500">Active / waiting runs</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{completeRuns.length}</p><p className="text-[9px] text-slate-500">Completed in history</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{failedRuns.length}</p><p className="text-[9px] text-slate-500">Failed / uncertain runs</p></div>
        <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3"><p className="text-xl font-semibold text-amber-100">{approvals.length}</p><p className="text-[9px] text-amber-200/60">Workflow approvals</p></div>
      </div>
      {loading ? <p className="py-12 text-center text-xs text-slate-500"><Loader2 className="mr-2 inline h-4 w-4 animate-spin"/>Loading office activity…</p> : <div className="grid gap-4 2xl:grid-cols-2">
        <div className="rounded-xl border border-amber-300/20 bg-[#171b29] p-4">
          <div className="mb-3 flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-amber-300"/><h3 className="text-xs font-semibold text-amber-100">Human approval queue</h3><span className="ml-auto text-[9px] text-amber-200/60">{approvals.length} pending</span></div>
          {approvals.length === 0 ? <EmptyState title="No workflow approvals waiting" description="Approval nodes pause their workflow until a manager reviews the checkpoint." /> :
            <div className="max-h-[520px] space-y-2 overflow-y-auto">{approvals.map(approval => <article key={approval.id} className="rounded-lg border border-amber-300/10 bg-black/20 p-3">
              <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h4 className="text-[11px] font-semibold text-white">{approval.title}</h4><p className="mt-1 text-[9px] text-slate-500">{approval.workflowName} · {approval.triggerType} · node {approval.nodeId}</p></div>
                <span className="flex shrink-0 items-center gap-1.5">
                  {(() => {
                    if (!approval.expiresAt) return null
                    const minutesLeft = Math.round((new Date(approval.expiresAt).getTime() - Date.now()) / 60_000)
                    if (!Number.isFinite(minutesLeft) || minutesLeft <= 0) return null
                    const label = minutesLeft >= 60 ? `expires in ${Math.floor(minutesLeft / 60)}h ${minutesLeft % 60}m` : `expires in ${minutesLeft}m`
                    const urgent = minutesLeft <= 15
                    return <span data-testid="approval-expires-in" className={`rounded px-2 py-1 text-[8px] ${urgent ? 'bg-rose-400/15 text-rose-200' : 'bg-slate-700/60 text-slate-300'}`}>{label}</span>
                  })()}
                  <span className="rounded bg-amber-300/10 px-2 py-1 text-[8px] text-amber-200">Waiting</span>
                </span></div>
              {approval.message && <p className="mt-2 whitespace-pre-wrap break-words text-[10px] leading-4 text-slate-300">{approval.message}</p>}
              {feedbackApprovalId === approval.id && <div className="mt-2">
                <label className="text-[9px] font-semibold text-amber-200" htmlFor={`feedback-${approval.id}`}>Feedback for the AI employee</label>
                <textarea id={`feedback-${approval.id}`} value={feedbackText} onChange={event => setFeedbackText(event.target.value)} rows={3} maxLength={4000}
                  placeholder="e.g. Make it shorter and offer a 10% discount instead"
                  className="mt-1 w-full rounded-md border border-amber-300/20 bg-black/30 p-2 text-[10px] text-slate-200" />
                <div className="mt-1 flex justify-end gap-2">
                  <button type="button" onClick={() => { setFeedbackApprovalId(null); setFeedbackText('') }} className="rounded-md border border-white/10 px-2.5 py-1.5 text-[9px] text-slate-400">Cancel</button>
                  <button type="button" disabled={feedbackText.trim().length === 0 || Boolean(actingApprovalId)} onClick={() => void resolveApproval(approval, 'sent_back', feedbackText.trim())}
                    className="rounded-md bg-amber-500/90 px-2.5 py-1.5 text-[9px] font-semibold text-black disabled:opacity-50">{actingApprovalId === approval.id ? <Loader2 className="inline h-3 w-3 animate-spin"/> : null}Send back</button>
                </div>
              </div>}
              <div className="mt-3 flex items-center justify-between gap-2"><span className="font-mono text-[8px] text-slate-600">{approval.runId.slice(0, 20)}</span><div className="flex gap-2">
                <button type="button" onClick={() => void resolveApproval(approval, 'rejected')} disabled={Boolean(actingApprovalId)} className="rounded-md border border-rose-300/20 px-2.5 py-1.5 text-[9px] text-rose-200 disabled:opacity-50">Reject</button>
                <button type="button" onClick={() => { setFeedbackApprovalId(feedbackApprovalId === approval.id ? null : approval.id); setFeedbackText('') }} disabled={Boolean(actingApprovalId)} className="rounded-md border border-amber-300/30 px-2.5 py-1.5 text-[9px] text-amber-200 disabled:opacity-50">Revise…</button>
                <button type="button" onClick={() => void resolveApproval(approval, 'approved')} disabled={Boolean(actingApprovalId)} className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1.5 text-[9px] font-semibold text-white disabled:opacity-50">{actingApprovalId === approval.id ? <Loader2 className="h-3 w-3 animate-spin"/> : <CheckCircle2 className="h-3 w-3"/>}Approve</button>
              </div></div>
            </article>)}</div>}
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center gap-2"><Workflow className="h-4 w-4 text-violet-300"/><h3 className="text-xs font-semibold text-white">Office workflow executions</h3><span className="ml-auto text-[9px] text-slate-500">{runs.length} recent</span></div>
          {runs.length === 0 ? <EmptyState title="No office executions yet" description="Start a published workflow from its Manual Trigger, schedule, event or webhook." /> :
            <div className="max-h-[520px] space-y-2 overflow-y-auto">{runs.map(run => <article key={run.id} className="rounded-lg border border-white/5 bg-black/20 p-3">
              <div className="flex items-center justify-between gap-2"><span className="font-mono text-[9px] text-slate-400">{run.id}</span><span className={run.status === 'completed' ? 'text-[9px] text-emerald-300' : run.status === 'failed' || run.status === 'outcome_unknown' ? 'text-[9px] text-rose-300' : run.status === 'waiting_approval' ? 'text-[9px] text-amber-300' : 'text-[9px] text-cyan-300'}>{run.status.replaceAll('_', ' ')}</span></div>
              <p className="mt-1 text-[9px] text-slate-500">{run.trigger_type} · version {run.workflow_version} · attempt {run.attempt} · {new Date(run.created_at).toLocaleString()}</p>
              <button type="button" onClick={() => void inspectRun(run.id)} className="mt-2 rounded-md border border-violet-300/20 px-2.5 py-1.5 text-[9px] font-semibold text-violet-200">Inspect execution</button>
              {run.current_node_id && <p className="mt-1 text-[9px] text-cyan-200">Current node: {run.current_node_id}</p>}
              {run.error_code && <p className="mt-1 break-words text-[9px] text-rose-300">{run.error_code}: {run.error_message}</p>}
            </article>)}</div>}
          {selectedRunId && <div className="mt-3 rounded-xl border border-violet-300/15 bg-black/20 p-3" data-testid="office-run-detail">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><p className="text-[9px] font-semibold uppercase tracking-[.14em] text-violet-200">Execution inspector</p><p className="mt-1 font-mono text-[9px] text-slate-500">{selectedRunId}</p></div><button type="button" onClick={() => { setSelectedRunId(null); setSelectedRunDetail(null); setRunDetailError(null); runDetailGeneration.current += 1 }} className="text-[9px] text-slate-500">Close</button></div>
            {runDetailError && <p role="alert" className="text-[10px] text-rose-300">{runDetailError}</p>}
            {runDetailLoading && !selectedRunDetail && <p className="text-[10px] text-slate-500">Loading node execution checkpoints…</p>}
            {selectedRunDetail && <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] text-slate-300">{selectedRunDetail.run.trigger_type} · workflow version {selectedRunDetail.run.workflow_version} · attempt {selectedRunDetail.run.attempt}</span><span className="text-[9px] text-slate-500">{selectedRunDetail.steps.length} node checkpoints</span></div>
              {canManage && <div className="flex flex-wrap gap-2">
                {['queued','running','waiting_approval'].includes(selectedRunDetail.run.status) && <button type="button" onClick={() => void actOnRun(selectedRunId, 'cancel')} disabled={Boolean(runActionId)} className="rounded-md border border-rose-300/20 px-2.5 py-1.5 text-[9px] text-rose-200 disabled:opacity-50">{runActionId === selectedRunId ? 'Working…' : 'Cancel run'}</button>}
                {selectedRunDetail.run.status === 'failed' && <button type="button" onClick={() => void actOnRun(selectedRunId, 'retry')} disabled={Boolean(runActionId)} className="rounded-md border border-cyan-300/20 bg-cyan-300/5 px-2.5 py-1.5 text-[9px] text-cyan-200 disabled:opacity-50">{runActionId === selectedRunId ? 'Queueing…' : 'Retry safe run'}</button>}
              </div>}
              <div className="max-h-[520px] space-y-2 overflow-y-auto">{selectedRunDetail.steps.map(step => <article key={step.node_id} className="rounded-lg border border-white/5 bg-white/[.025] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] font-semibold text-white">{step.node_type.replaceAll('_',' ')} · {step.node_id}</span><span className={step.status === 'succeeded' ? 'text-[9px] text-emerald-300' : step.status === 'failed' ? 'text-[9px] text-rose-300' : step.status === 'waiting_approval' ? 'text-[9px] text-amber-200' : step.status === 'skipped' ? 'text-[9px] text-slate-500' : 'text-[9px] text-cyan-200'}>{step.status}</span></div>
                {step.error_code && <p className="mt-2 break-words text-[9px] text-rose-300">{step.error_code}: {step.error_message}</p>}
                {step.input !== null && step.input !== undefined && <details className="mt-2"><summary className="cursor-pointer text-[9px] text-slate-500">Input payload</summary><pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 text-[8px] text-slate-400">{JSON.stringify(step.input, null, 2)}</pre></details>}
                {step.output !== null && step.output !== undefined && <details className="mt-2" open><summary className="cursor-pointer text-[9px] text-slate-500">Recorded output</summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 text-[8px] text-slate-300">{JSON.stringify(step.output, null, 2)}</pre></details>}
                <p className="mt-2 text-[8px] text-slate-600">{step.started_at ? new Date(step.started_at).toLocaleString() : 'Not started'}{step.finished_at ? ` · ${new Date(step.finished_at).toLocaleString()}` : ''}</p>
              </article>)}</div>
            </div>}
          </div>}
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center gap-2"><Bot className="h-4 w-4 text-violet-300"/><h3 className="text-xs font-semibold text-white">AI employee activity</h3><span className="ml-auto text-[9px] text-slate-500">{events.length} events</span></div>
          {events.length === 0 ? <EmptyState title="No AI activity recorded" description="Agent tool calls, proposals and completed runs will appear here." /> :
            <div className="max-h-80 space-y-1.5 overflow-y-auto">{events.map(event => <div key={event.id} className="flex items-start gap-2 rounded-lg bg-black/20 p-2">
              <span className={`mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${event.tone === 'ok' ? 'bg-emerald-400' : event.tone === 'fail' ? 'bg-rose-400' : 'bg-cyan-400'}`}/>
              <div className="min-w-0 flex-1"><p className="text-[10px] leading-4 text-slate-300">{event.summary}</p><p className="mt-1 text-[8px] text-slate-600">{event.agentModel || 'AI employee'} · {new Date(event.timestamp).toLocaleString()}</p></div>
            </div>)}</div>}
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center gap-2"><Database className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-semibold text-white">Office notifications</h3><span className="ml-auto text-[9px] text-slate-500">{notifications.length} records</span></div>
          {notifications.length === 0 ? <EmptyState title="No office notifications" description="Notification nodes persist their result to the office inbox and link it to the originating run." /> :
            <div className="max-h-80 space-y-2 overflow-y-auto">{notifications.map(item => <article key={item.id} className="rounded-lg border border-white/5 bg-black/20 p-2.5">
              <div className="flex items-center justify-between gap-2"><h4 className="text-[10px] font-semibold text-slate-200">{item.title}</h4><span className={item.severity === 'error' ? 'text-[8px] text-rose-300' : item.severity === 'warning' ? 'text-[8px] text-amber-300' : item.severity === 'success' ? 'text-[8px] text-emerald-300' : 'text-[8px] text-cyan-300'}>{item.severity}</span></div>
              {item.message && <p className="mt-1 whitespace-pre-wrap break-words text-[9px] text-slate-400">{item.message}</p>}
              <p className="mt-1 text-[8px] text-slate-600">{new Date(item.created_at).toLocaleString()} · {item.run_id.slice(0, 16)}</p>
            </article>)}</div>}
        </div>
      </div>}
    </section>
  )
}
