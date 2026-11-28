'use client'

import { useState } from 'react'
import type { ReactNode } from 'react'
import { Activity, Bot, BriefcaseBusiness, Cable, Clock3, Settings2, Workflow, X } from 'lucide-react'

export type OfficeInspectorTab =
  | 'overview'
  | 'assigned-work'
  | 'workflows'
  | 'triggers'
  | 'integrations'
  | 'ai-employee'
  | 'execution-history'

const TABS: Array<{ id: OfficeInspectorTab; label: string; icon: typeof Activity }> = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'assigned-work', label: 'Assigned work', icon: BriefcaseBusiness },
  { id: 'workflows', label: 'Office workflows', icon: Workflow },
  { id: 'triggers', label: 'Triggers & webhooks', icon: Cable },
  { id: 'integrations', label: 'HTTP & integrations', icon: Settings2 },
  { id: 'ai-employee', label: 'AI employee config', icon: Bot },
  { id: 'execution-history', label: 'Execution history', icon: Clock3 },
]

export function OfficeWorkstationInspector({
  workstationId,
  eyebrow,
  title,
  subtitle,
  tone = 'violet',
  panels,
  onClose,
}: {
  workstationId: string
  eyebrow: string
  title: string
  subtitle: string
  tone?: 'cyan' | 'violet'
  panels: Partial<Record<OfficeInspectorTab, ReactNode>>
  onClose: () => void
}) {
  // The parent remounts this inspector with key={workstationId}, so the tab
  // state resets to 'overview' for every new workstation without an effect.
  const [activeTab, setActiveTab] = useState<OfficeInspectorTab>('overview')
  const accent = tone === 'cyan' ? 'text-cyan-300' : 'text-violet-300'

  return (
    <aside data-testid="office-workstation-inspector" data-workstation-id={workstationId}
      className="min-w-0 overflow-hidden rounded-2xl border border-violet-300/15 bg-[#111827] shadow-xl">
      <div className="flex items-start justify-between gap-3 border-b border-white/5 p-4">
        <div className="min-w-0"><p className={`text-[9px] font-semibold uppercase tracking-[.18em] ${accent}`}>{eyebrow}</p><h3 className="mt-1 truncate text-sm font-semibold text-white">{title}</h3><p className="mt-1 truncate text-[10px] text-slate-400">{subtitle}</p></div>
        <button type="button" onClick={onClose} aria-label="Close workstation inspector" className="rounded-lg border border-white/10 p-2 text-slate-400 hover:text-white"><X className="h-3.5 w-3.5"/></button>
      </div>
      <nav aria-label="Workstation inspector sections" className="grid grid-cols-2 gap-1 border-b border-white/5 bg-black/15 p-2 sm:grid-cols-3">
        {TABS.map(tab => {
          const Icon = tab.icon
          const selected = activeTab === tab.id
          return <button key={tab.id} type="button" role="tab" aria-selected={selected} aria-controls={`office-inspector-panel-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
            className={`flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-2 text-left text-[9px] font-medium transition ${selected ? 'border-violet-300/25 bg-violet-300/10 text-violet-100' : 'border-transparent text-slate-500 hover:bg-white/[.04] hover:text-slate-300'}`}>
            <Icon className="h-3 w-3 shrink-0"/><span className="truncate">{tab.label}</span>
          </button>
        })}
      </nav>
      <div id={`office-inspector-panel-${activeTab}`} role="tabpanel" className="max-h-[min(72vh,820px)] min-h-[280px] overflow-y-auto p-4">
        {panels[activeTab] ?? <p className="rounded-lg border border-dashed border-white/10 p-4 text-[10px] text-slate-500">No records are available in this section yet.</p>}
      </div>
    </aside>
  )
}
