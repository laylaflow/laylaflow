'use client'

/**
 * Single "add a step" picker. Opened from the plus buttons; replaces the
 * side palette. First screen: search plus a few groups. Choosing Apps (or
 * searching an app) lists that app's triggers or actions.
 */
import { useMemo, useState } from 'react'
import { ArrowLeft, ChevronRight, Search } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useAppStore } from '@/lib/store'
import { getNodeTypeConfig } from '@/lib/node-config'
import { appChoices, groupNodes, pickerApps, pickerGroups, searchPicker, type PickerChoice, type PickerGroupId, type PickerMode } from '@/lib/node-picker'
import type { NodeTypeConfig } from '@/lib/types'

/** Dispatched by the top bar's "Add a step" button; the editor opens the picker. */
export const OPEN_NODE_PICKER_EVENT = 'laylaflow:open-node-picker'

type View = { kind: 'home' } | { kind: 'group'; id: PickerGroupId } | { kind: 'app'; key: string }

const rowClass = 'flex w-full items-center gap-3 rounded-lg border border-transparent p-2.5 text-left hover:border-slate-200 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40'

interface NodePickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** True when the step will be connected to an existing step, so it is never a trigger. */
  connected: boolean
  /** Add the chosen step. The editor decides where it goes and how it is wired. */
  onPick: (type: string, dataPatch: Record<string, unknown>) => void
}

export function NodePicker({ open, onOpenChange, connected, onPick }: NodePickerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <PickerBody connected={connected} onPick={choice => onPick(choice.type, choice.dataPatch)} onClose={() => onOpenChange(false)} />}
    </Dialog>
  )
}

function PickerBody({ connected, onPick, onClose }: { connected: boolean; onPick: (choice: { type: string; dataPatch: Record<string, unknown> }) => void; onClose: () => void }) {
  const nodes = useAppStore(s => s.workflowDefinition.nodes)
  const integrations = useAppStore(s => s.integrations)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<View>({ kind: 'home' })

  const hasTrigger = nodes.some(n => getNodeTypeConfig(n.type)?.editor === 'trigger')
  const mode: PickerMode = connected || hasTrigger ? 'next' : 'trigger'
  const groups = pickerGroups(mode)
  const results = useMemo(() => searchPicker(query, integrations, mode), [query, integrations, mode])
  const apps = useMemo(() => pickerApps(integrations, mode), [integrations, mode])

  function add(type: string, dataPatch: Record<string, unknown> = {}) {
    onPick({ type, dataPatch })
    onClose()
  }

  const NodeRow = ({ config }: { config: NodeTypeConfig }) => (
    <button type="button" className={rowClass} onClick={() => add(config.type)}>
      <span className="h-8 w-8 shrink-0 rounded-md" style={{ backgroundColor: `${config.color}22`, border: `1px solid ${config.color}55` }} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-800">{config.label}</span>
        <span className="block truncate text-xs text-slate-500">{config.description}</span>
      </span>
    </button>
  )
  const ChoiceRow = ({ choice }: { choice: PickerChoice }) => (
    <button type="button" className={rowClass} onClick={() => add(choice.type, choice.dataPatch)}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-800">{choice.label}</span>
        <span className="block truncate text-xs text-slate-500">{choice.description}</span>
      </span>
    </button>
  )
  const AppRow = ({ app }: { app: { key: string; name: string; logoUrl: string } }) => (
    <button type="button" className={rowClass} onClick={() => { setQuery(''); setView({ kind: 'app', key: app.key }) }}>
      {app.logoUrl ? <img src={app.logoUrl} alt="" className="h-8 w-8 shrink-0 rounded-md object-contain" /> : <span className="h-8 w-8 shrink-0 rounded-md bg-slate-100" aria-hidden />}
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{app.name}</span>
      <ChevronRight className="h-4 w-4 text-slate-400" aria-hidden />
    </button>
  )

  const searching = query.trim().length > 0
  const group = view.kind === 'group' ? groups.find(g => g.id === view.id) : undefined
  const appIntegration = view.kind === 'app' ? integrations.find(i => i.key === view.key) : undefined
  const title = view.kind === 'home' || searching ? (mode === 'trigger' ? 'What triggers this workflow?' : 'What happens next?') : view.kind === 'app' ? (appIntegration?.name ?? 'App') : (group?.label ?? '')

  return (
    <DialogContent className="max-h-[80vh] gap-3 overflow-hidden p-4 sm:max-w-md" data-testid="node-picker">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 text-base">
          {view.kind !== 'home' && !searching && (
            <button type="button" aria-label="Back" onClick={() => setView({ kind: 'home' })} className="rounded p-1 hover:bg-slate-100"><ArrowLeft className="h-4 w-4" /></button>
          )}
          {title}
        </DialogTitle>
        <DialogDescription className="sr-only">Search or choose a step to add to the workflow.</DialogDescription>
      </DialogHeader>
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
        <Input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="Search steps and apps" aria-label="Search steps and apps" className="pl-8" />
      </div>
      <div className="-mx-1 flex max-h-[55vh] flex-col gap-0.5 overflow-y-auto px-1">
        {searching ? (
          <>
            {results.nodes.map(c => <NodeRow key={c.type} config={c} />)}
            {results.apps.map(a => <AppRow key={a.key} app={a} />)}
            {results.nodes.length === 0 && results.apps.length === 0 && <p className="py-6 text-center text-sm text-slate-500">Nothing matches that search.</p>}
          </>
        ) : view.kind === 'home' ? (
          groups.map(g => (
            <button key={g.id} type="button" className={rowClass} onClick={() => setView({ kind: 'group', id: g.id })}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-slate-800">{g.label}</span>
                <span className="block truncate text-xs text-slate-500">{g.description}</span>
              </span>
              <ChevronRight className="h-4 w-4 text-slate-400" aria-hidden />
            </button>
          ))
        ) : view.kind === 'group' && group ? (
          group.id === 'apps'
            ? (apps.length ? apps.map(a => <AppRow key={a.key} app={a} />) : <p className="py-6 text-center text-sm text-slate-500">No apps available yet.</p>)
            : groupNodes(group, mode).map(c => <NodeRow key={c.type} config={c} />)
        ) : appIntegration ? (
          appChoices(appIntegration, mode).map(c => <ChoiceRow key={`${c.type}-${c.dataPatch.operation ?? c.dataPatch.event}`} choice={c} />)
        ) : null}
      </div>
    </DialogContent>
  )
}
