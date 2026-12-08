'use client'

/**
 * LaylaFlow's app directory for the canvas add-step flow. The catalog is backed
 * by the server-provided integration manifests; this component owns only
 * presentation and a browser-local starred-app preference.
 */
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft, ChevronRight, Search, Star, Grid2X2, Sparkles, Share2, Target, Wrench, Zap,
  MessageSquare, Users, Megaphone, ListChecks, Database, Code2, RefreshCw, AlertCircle,
} from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { MissingStepHelp } from './missing-step-help'
import { useAppStore } from '@/lib/store'
import { groupOperations } from '@/lib/operation-groups'
import { getNodeTypeConfig } from '@/lib/node-config'
import {
  PICKER_CATEGORIES, appChoices, builtInChoices, builtInStepChoices, groupNodes, pickerApps, pickerAppsForSection, pickerGroups, pushRecentApp, searchPicker,
  type PickerChoice, type PickerGroupId, type PickerMode, type PickerSectionId,
} from '@/lib/node-picker'
import type { Integration, NodeTypeConfig } from '@/lib/types'
import { cn } from '@/lib/utils'

type View = { kind: 'home' } | { kind: 'group'; id: PickerGroupId } | { kind: 'app'; key: string }

const STARRED_STORAGE_KEY = 'laylaflow:node-picker:starred:v1'
const RECENT_STORAGE_KEY = 'laylaflow:node-picker:recent:v1'
const rowClass = 'flex w-full min-w-0 items-center gap-2 rounded-lg border border-transparent px-2 py-2 text-left transition-colors hover:border-slate-200 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 dark:hover:border-slate-700 dark:hover:bg-slate-800'
const CATEGORY_ICONS: Record<string, typeof Star> = {
  social: Share2, lead_generation: Target, communication: MessageSquare, crm: Users, marketing: Megaphone,
  productivity: ListChecks, data_storage: Database, developer: Code2, built_in: Wrench,
}
const sections: Array<{ id: PickerSectionId; label: string; icon: typeof Star }> = [
  { id: 'starred', label: 'Starred apps', icon: Star },
  { id: 'all', label: 'All apps', icon: Grid2X2 },
  { id: 'popular', label: 'Most popular', icon: Sparkles },
  ...PICKER_CATEGORIES.map(category => ({ id: category.id as PickerSectionId, label: category.label, icon: CATEGORY_ICONS[category.id] })),
]

function NodeRow({ config, onAdd }: { config: NodeTypeConfig; onAdd: (type: string, dataPatch?: Record<string, unknown>) => void }) {
  return (
  <button type="button" className={rowClass} onClick={() => onAdd(config.type)}>
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg" style={{ backgroundColor: `${config.color}22`, border: `1px solid ${config.color}55` }}>
      <Zap className="h-4 w-4" style={{ color: config.color }} aria-hidden />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block break-words text-sm font-medium text-slate-800 dark:text-slate-100">{config.label}</span>
      <span className="line-clamp-2 break-words text-xs text-slate-500" title={config.description}>{config.description}</span>
    </span>
    <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
  </button>
  )
}

function ChoiceRow({ choice, logoUrl, onAdd }: { choice: PickerChoice; logoUrl?: string; onAdd: (type: string, dataPatch?: Record<string, unknown>) => void }) {
  return (
  <button type="button" className={rowClass} onClick={() => onAdd(choice.type, choice.dataPatch)}>
    {logoUrl
      ? <img src={logoUrl} alt="" className="h-7 w-7 shrink-0 rounded-md bg-white object-contain p-0.5" />
      : <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
        <Zap className="h-4 w-4" aria-hidden />
      </span>}
    <span className="min-w-0 flex-1">
      <span className="block break-words text-sm font-medium text-slate-800 dark:text-slate-100">{choice.label}</span>
      <span className="line-clamp-2 break-words text-xs text-slate-500" title={choice.description}>{choice.description}</span>
    </span>
    <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide', choice.type.endsWith('_trigger') ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300')}>
      {choice.type.endsWith('_trigger') ? 'Trigger' : 'Action'}
    </span>
    <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
  </button>
  )
}

function AppRow({ app, mode, starred, onOpen, onToggleStar }: { app: { key: string; name: string; logoUrl: string; triggerCount: number; actionCount: number }; mode: PickerMode; starred: boolean; onOpen: (key: string) => void; onToggleStar: (key: string) => void }) {
  return (
  <div className="group flex min-w-0 items-center gap-1 rounded-lg border border-transparent hover:border-slate-200 hover:bg-slate-50 dark:hover:border-slate-700 dark:hover:bg-slate-800">
    <button type="button" className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40" onClick={() => onOpen(app.key)}>
      {app.logoUrl
        ? <img src={app.logoUrl} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-lg bg-white object-contain p-1" />
        : <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-sm font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-200">{app.name.slice(0, 1).toUpperCase()}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100">{app.name}</span>
        <span className="block text-xs text-slate-500">{mode === 'trigger' ? `${app.triggerCount} trigger${app.triggerCount === 1 ? '' : 's'}` : `${app.actionCount} available action${app.actionCount === 1 ? '' : 's'}`}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
    </button>
    <button
      type="button"
      aria-label={starred ? `Remove ${app.name} from starred apps` : `Star ${app.name}`}
      aria-pressed={starred}
      onClick={() => onToggleStar(app.key)}
      className="mr-2 rounded-md p-2 text-slate-400 hover:bg-white hover:text-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 dark:hover:bg-slate-700"
    >
      <Star className={cn('h-4 w-4', starred && 'fill-amber-400 text-amber-500')} />
    </button>
  </div>
  )
}

interface NodePickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  connected: boolean
  onPick: (type: string, dataPatch: Record<string, unknown>) => void
}

export function NodePicker({ open, onOpenChange, connected, onPick }: NodePickerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <PickerBody connected={connected} onPick={choice => onPick(choice.type, choice.dataPatch)} onClose={() => onOpenChange(false)} />}
    </Dialog>
  )
}

function PickerBody({ connected, onPick, onClose }: {
  connected: boolean
  onPick: (choice: { type: string; dataPatch: Record<string, unknown> }) => void
  onClose: () => void
}) {
  const nodes = useAppStore(state => state.workflowDefinition.nodes)
  const integrations = useAppStore(state => state.integrations)
  const status = useAppStore(state => state.integrationsStatus)
  const reload = useAppStore(state => state.fetchIntegrations)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<View>({ kind: 'home' })
  const [section, setSection] = useState<PickerSectionId>('all')
  const [starredKeys, setStarredKeys] = useState<string[]>([])
  const [starredLoaded, setStarredLoaded] = useState(false)
  const [recentKeys, setRecentKeys] = useState<string[]>([])

  const hasTrigger = nodes.some(node => getNodeTypeConfig(node.type)?.editor === 'trigger')
  const mode: PickerMode = connected || hasTrigger ? 'next' : 'trigger'
  const groups = pickerGroups(mode)
  const results = useMemo(() => searchPicker(query, integrations, mode), [query, integrations, mode])
  const apps = useMemo(() => pickerApps(integrations, mode), [integrations, mode])
  const starredSet = useMemo(() => new Set(starredKeys), [starredKeys])
  const visibleApps = useMemo(() => pickerAppsForSection(apps, section, starredSet), [apps, section, starredSet])
  const recentApps = useMemo(() => recentKeys.map(key => apps.find(app => app.key === key)).filter((app): app is NonNullable<typeof app> => Boolean(app)), [recentKeys, apps])
  const appIntegration = view.kind === 'app' ? integrations.find(integration => integration.key === view.key) : undefined
  const selectedGroup = view.kind === 'group' ? groups.find(group => group.id === view.id) : undefined
  const searching = query.trim().length > 0

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STARRED_STORAGE_KEY)
      if (raw) {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed)) setStarredKeys(parsed.filter((key): key is string => typeof key === 'string' && key.length <= 100).slice(0, 200))
      }
    } catch {
      // Starred apps are a convenience preference; an unavailable/corrupt
      // browser store must never prevent the workflow picker from opening.
    } finally {
      setStarredLoaded(true)
    }
  }, [])

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(RECENT_STORAGE_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : []
      if (Array.isArray(parsed)) setRecentKeys(parsed.filter((key): key is string => typeof key === 'string' && key.length <= 100).slice(0, 6))
    } catch {
      // Recent apps are a convenience only; a blocked browser store must never stop the picker opening.
    }
  }, [])

  useEffect(() => {
    if (!starredLoaded) return
    try {
      window.localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(starredKeys))
    } catch {
      // The catalog remains usable when browser storage is disabled or full.
    }
  }, [starredKeys, starredLoaded])

  function add(type: string, dataPatch: Record<string, unknown> = {}) {
    const appKey = typeof dataPatch.integration === 'string' ? dataPatch.integration : ''
    if (appKey) {
      const next = pushRecentApp(recentKeys, appKey)
      setRecentKeys(next)
      try { window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next)) } catch { /* convenience only */ }
    }
    onPick({ type, dataPatch })
    onClose()
  }

  function toggleStar(key: string) {
    setStarredKeys(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key].slice(-200))
  }

  function openApp(key: string) {
    setQuery('')
    setView({ kind: 'app', key })
  }

  const title = view.kind === 'app'
    ? appIntegration?.name ?? 'Application'
    : view.kind === 'group'
      ? selectedGroup?.label ?? 'Built-in tools'
      : searching ? 'Search results' : sections.find(item => item.id === section)?.label ?? 'All apps'

  return (
    <DialogContent className="flex h-[min(78vh,650px)] w-[min(94vw,880px)] max-w-[880px] flex-col gap-0 overflow-hidden p-0 sm:flex-row" data-testid="node-picker">
      <DialogHeader className="sr-only">
        <DialogTitle>Add a workflow step</DialogTitle>
        <DialogDescription>Browse apps, social media integrations, lead generation tools and built-in workflow steps.</DialogDescription>
      </DialogHeader>
      <aside className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50 p-2 sm:w-40 sm:flex-col sm:gap-1 sm:overflow-y-auto sm:border-b-0 sm:border-r sm:p-2 dark:border-slate-800 dark:bg-slate-950" aria-label="Application categories">
        {sections.map(item => {
          const Icon = item.icon
          const active = section === item.id && view.kind !== 'app' && view.kind !== 'group' && !searching
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => { setSection(item.id); setView({ kind: 'home' }); setQuery('') }}
              aria-current={active ? 'page' : undefined}
              className={cn('flex shrink-0 items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium transition-colors sm:w-full', active ? 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300' : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-900')}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="whitespace-nowrap">{item.label}</span>
              {item.id === 'starred' && starredKeys.length > 0 && <span className="ml-auto hidden rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] sm:inline dark:bg-slate-800">{starredKeys.length}</span>}
            </button>
          )
        })}
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-4">
        <div className="mb-4 flex items-center gap-2">
          {(view.kind !== 'home' || searching) && (
            <button type="button" aria-label="Back to app catalog" onClick={() => { setView({ kind: 'home' }); setQuery('') }} className="rounded-md p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              {view.kind === 'app' && !searching && appIntegration?.logoUrl && <img src={appIntegration.logoUrl} alt="" className="h-5 w-5 shrink-0 object-contain" />}
              {title}
            </h2>
            <p className="text-xs text-slate-500">{mode === 'trigger' ? 'Choose what starts this workflow' : 'Choose an app and an action to add to your workflow'}</p>
          </div>
        </div>

        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="Search all apps or modules" aria-label="Search all apps or modules" className="h-10 pl-9" />
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
          {searching ? (
            <>
              {results.apps.map(app => <AppRow key={app.key} app={app} mode={mode} starred={starredSet.has(app.key)} onOpen={openApp} onToggleStar={toggleStar} />)}
              {results.choices.map(({ appKey, choice }) => <ChoiceRow key={`${appKey}-${choice.type}-${choice.dataPatch.operation ?? choice.dataPatch.event}`} choice={choice} logoUrl={integrations.find(integration => integration.key === appKey)?.logoUrl} onAdd={add} />)}
              {results.builtIn.map(choice => <ChoiceRow key={`built-in-${choice.label}`} choice={choice} onAdd={add} />)}
              {results.nodes.map(config => <NodeRow key={config.type} config={config} onAdd={add} />)}
              {results.apps.length === 0 && results.choices.length === 0 && results.builtIn.length === 0 && results.nodes.length === 0 && (
                <MissingStepHelp key={query.trim().toLowerCase()} query={query} canAddHttp={mode === 'next'} onAddHttp={() => add('http_request')} />
              )}
            </>
          ) : view.kind === 'app' && appIntegration ? (
            <>
              <div className="mb-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                {appIntegration.description || `Choose a ${mode === 'trigger' ? 'trigger' : 'module'} for ${appIntegration.name}.`}
              </div>
              {groupOperations(appChoices(appIntegration, mode)).map(entry => (
                <div key={entry.group ?? 'ungrouped'} className="space-y-1">
                  {entry.group && <h3 className="px-3 pb-0.5 pt-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400" data-testid="picker-group-heading">{entry.group}</h3>}
                  {entry.operations.map(choice => <ChoiceRow key={`${choice.type}-${choice.dataPatch.operation ?? choice.dataPatch.event}`} choice={choice} logoUrl={appIntegration.logoUrl} onAdd={add} />)}
                </div>
              ))}
              {appChoices(appIntegration, mode).length === 0 && (
                <p className="py-10 text-center text-sm text-slate-500">This app has no registered {mode === 'trigger' ? 'trigger' : 'runnable actions'} available in this workflow position.</p>
              )}
            </>
          ) : view.kind === 'group' && selectedGroup ? (
            <>
              {groupNodes(selectedGroup, mode).map(config => <NodeRow key={config.type} config={config} onAdd={add} />)}
              {selectedGroup.id === 'trigger' && builtInChoices(mode).map(choice => <ChoiceRow key={`built-in-${choice.label}`} choice={choice} onAdd={add} />)}
              {selectedGroup.id === 'logic' && builtInStepChoices(mode).map(choice => <ChoiceRow key={`built-in-${choice.label}`} choice={choice} onAdd={add} />)}
            </>
          ) : section === 'built_in' ? (
            groups.filter(group => group.id !== 'apps').map(group => (
              <button key={group.id} type="button" className={rowClass} onClick={() => setView({ kind: 'group', id: group.id })}>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">{group.label}</span>
                  <span className="block truncate text-xs text-slate-500">{group.description}</span>
                </span>
                <ChevronRight className="h-4 w-4 text-slate-400" />
              </button>
            ))
          ) : (
            status === 'loading' || (status === 'idle' && integrations.length === 0) ? (
              <p role="status" className="py-10 text-center text-sm text-slate-500">Loading apps…</p>
            ) : status === 'error' && integrations.length === 0 ? (
              <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center text-sm text-slate-600">
                <AlertCircle className="h-5 w-5 text-red-500" aria-hidden />
                <p>The app directory could not be loaded.</p>
                <button type="button" onClick={() => void reload()} className="inline-flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50">
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Try again
                </button>
              </div>
            ) : <>
              {section === 'all' && builtInChoices(mode).length > 0 && (
                <div className="space-y-1 pb-2" data-testid="picker-built-in">
                  <h3 className="px-3 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Quick start</h3>
                  {builtInChoices(mode).map(choice => <ChoiceRow key={`built-in-${choice.label}`} choice={choice} onAdd={add} />)}
                </div>
              )}
              {section === 'all' && recentApps.length > 0 && (
                <div className="space-y-1 pb-2" data-testid="picker-recent">
                  <h3 className="px-3 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Recent</h3>
                  {recentApps.map(app => <AppRow key={`recent-${app.key}`} app={app} mode={mode} starred={starredSet.has(app.key)} onOpen={openApp} onToggleStar={toggleStar} />)}
                  <h3 className="px-3 pb-0.5 pt-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">All apps</h3>
                </div>
              )}
              {visibleApps.map(app => <AppRow key={app.key} app={app} mode={mode} starred={starredSet.has(app.key)} onOpen={openApp} onToggleStar={toggleStar} />)}
              {visibleApps.length === 0 && <p className="py-10 text-center text-sm text-slate-500">{section === 'starred' ? 'Star apps to keep them here for quick access.' : `No ${section === 'all' || section === 'popular' ? '' : (sections.find(item => item.id === section)?.label ?? '') + ' '}apps are available for this workflow position.`.replace('No  ', 'No ')}</p>}
            </>
          )}
        </div>
      </section>
    </DialogContent>
  )
}
