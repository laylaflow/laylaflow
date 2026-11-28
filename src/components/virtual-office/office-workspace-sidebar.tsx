'use client'

import { Activity, Bot, Clock3, Plug, Webhook, Workflow } from 'lucide-react'

export type OfficeArea = 'floor' | 'dual' | 'studio' | 'triggers' | 'integrations' | 'employees' | 'activity'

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
