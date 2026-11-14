'use client'

/**
 * Workflow Templates Gallery — modal.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: n8n has very limited templates; Zapier hides theirs behind
 * signup; Make has none on the canvas; ActivePieces has a few. None
 * offer a templates gallery directly on the editor. FlowPilot now lets
 * users open a gallery of pre-built workflow templates and insert one
 * in one click — the fastest path from signup to a running workflow.
 *
 * Strictly additive: a new file. No existing code is modified. The
 * modal is a centered dialog (like the existing ⌘K command palette)
 * that lists templates grouped by category. Clicking a template
 * calls the existing applyWorkflowDraft store action (same path the
 * AI Draft button uses) and closes itself.
 *
 * Closing affordances:
 *  - Escape key
 *  - Click outside the modal (backdrop)
 *  - The X button
 *  - Selecting a template (closes after applying)
 */

import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/lib/store'
import type { WorkflowTemplate } from '@/lib/template-helpers'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { TEMPLATE_CATALOG, catalogCategories, type TemplateCatalogEntry } from '@/lib/template-catalog'
import type { WorkflowDefinition } from '@/lib/types'
import { FREE_PREMIUM_TEMPLATE_IDS, canUseTemplate, normalizePlan } from '@/lib/template-plans'
import { api, ApiClientError } from '@/lib/api-client'
import { getNodeTypeConfig } from '@/lib/node-config'
import { addTemplateToCanvas, canvasContents, canvasHasContent, describeSetupItem, replaceWithTemplate, templateSetup } from '@/lib/template-insert'
import { LayoutGrid, Lock, Save, Trash2, X, Search } from 'lucide-react'
import { SaveTemplateDialog } from './save-template-dialog'
import { toast } from 'sonner'

export interface TemplatesGalleryProps {
  /** Open state. */
  open: boolean
  /** Close handler. */
  onClose: () => void
  /** Called after a template is placed, so the caller can offer the Finish setup dialog. */
  onInserted?: () => void
}

export function TemplatesGallery({ open, onClose, onInserted }: TemplatesGalleryProps) {
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const plan = useAppStore(s => s.org?.plan)
  const navigate = useAppStore(s => s.navigate)
  const [search, setSearch] = useState('')
  const [activeCategory, setActiveCategory] = useState<string>('All')
  // A template picked while the canvas has content waits here for Replace, Add or Cancel.
  const [pending, setPending] = useState<WorkflowTemplate | null>(null)
  // A premium template the plan does not include waits here for the Upgrade prompt.
  const [lockedPick, setLockedPick] = useState<string | null>(null)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  // This organization's own saved templates, loaded from the server each time the gallery opens.
  const [team, setTeam] = useState<WorkflowTemplate[]>([])
  const canManageTeam = useAppStore(s => s.user?.role === 'owner' || s.user?.role === 'admin')
  const TEAM = 'Your team'
  const [saveOpen, setSaveOpen] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    api.get<{ data: Array<{ id: string; name: string; description: string; definition: WorkflowDefinition }> }>('/api/v1/templates?scope=org&limit=100')
      .then(res => {
        if (cancelled || !res.success) return
        setTeam((res.data?.data ?? []).map(r => ({ id: r.id, name: r.name, description: r.description, category: TEAM, definition: r.definition })))
      })
      .catch(() => { /* the built-in templates still work without the team list */ })
    return () => { cancelled = true }
  }, [open, reload])

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (lockedPick) setLockedPick(null)
      else if (pending) setPending(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, pending, lockedPick])

  const catalog = useMemo<TemplateCatalogEntry[]>(() => [
    ...TEMPLATE_CATALOG,
    ...team.map(t => ({
      id: t.id, name: t.name, description: t.description, category: TEAM, premium: false,
      nodeCount: t.definition.nodes.length, edgeCount: t.definition.edges.length,
      nodeTypes: t.definition.nodes.slice(0, 5).map(x => x.type as string),
      needs: templateSetup(t.definition).map(describeSetupItem),
    })),
  ], [team])
  const categories = useMemo(() => ['All', ...catalogCategories(), ...(team.length ? [TEAM] : [])], [team])

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim()
    return catalog.filter(t => {
      const matchesCategory = activeCategory === 'All' || t.category === activeCategory
      if (!matchesCategory) return false
      if (!q) return true
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
      )
    })
  }, [search, activeCategory, catalog])

  const finish = (template: WorkflowTemplate, how: 'inserted' | 'added') => {
    const needs = templateSetup(useAppStore.getState().workflowDefinition).map(describeSetupItem)
    toast.success(`Template ${how}: ${template.name}`, {
      description: needs.length ? `Still needed: ${needs.join(', ')}.` : 'Nothing else to connect.',
    })
    setPending(null)
    onClose()
    if (needs.length) onInserted?.()
  }

  const place = (template: WorkflowTemplate) => {
    if (canvasHasContent(useAppStore.getState().workflowDefinition)) { setPending(template); return }
    applyWorkflowDraft(replaceWithTemplate(template))
    finish(template, 'inserted')
  }

  const deleteTeamTemplate = async (entry: TemplateCatalogEntry) => {
    if (!window.confirm(`Delete the team template "${entry.name}"? Workflows already made from it are not affected.`)) return
    try {
      await api.delete(`/api/v1/templates/${entry.id}`)
      setTeam(list => list.filter(t => t.id !== entry.id))
      toast.success('Team template deleted')
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Could not delete the template')
    }
  }

  // Starters are in the bundle. A premium template's steps come from the server, which checks the plan.
  const handlePick = async (entry: TemplateCatalogEntry) => {
    const saved = team.find(t => t.id === entry.id)
    if (saved) { place(structuredClone(saved)); return }
    if (!entry.premium) {
      const starter = STARTER_TEMPLATES.find(t => t.id === entry.id)
      if (starter) place(starter)
      return
    }
    if (!canUseTemplate(plan, entry)) { setLockedPick(entry.id); return }
    setLoadingId(entry.id)
    try {
      const res = await api.get<WorkflowTemplate>(`/api/v1/builtin-templates/${entry.id}`)
      if (res.success && res.data) place(res.data)
      else toast.error('Could not load the template')
    } catch (err) {
      const code = err instanceof ApiClientError ? (err.body as { code?: string }).code : undefined
      if (code === 'UPGRADE_REQUIRED') setLockedPick(entry.id)
      else toast.error(err instanceof ApiClientError ? err.message : 'Could not load the template')
    } finally {
      setLoadingId(null)
    }
  }

  const replaceCanvas = (template: WorkflowTemplate) => {
    applyWorkflowDraft(replaceWithTemplate(template))
    finish(template, 'inserted')
  }

  const addToCanvas = (template: WorkflowTemplate) => {
    applyWorkflowDraft(addTemplateToCanvas(useAppStore.getState().workflowDefinition, template))
    finish(template, 'added')
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 backdrop-blur-sm p-4 sm:p-8"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Workflow templates"
        className="relative mt-4 w-full max-w-3xl max-h-[80vh] flex flex-col rounded-2xl bg-white shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <LayoutGrid className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">Workflow templates</h2>
            <span className="text-[10px] text-slate-400">({catalog.length})</span>
          </div>
          <div className="flex items-center gap-3">
          {canManageTeam && (
            <button type="button" onClick={() => setSaveOpen(true)} data-testid="save-as-template" className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50" title="Save the workflow on the canvas as a template for your team">
              <Save className="h-3 w-3" /> Save current workflow
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600"
            aria-label="Close templates gallery"
            title="Close (Escape)"
          >
            <X className="h-4 w-4" />
          </button>
          </div>
        </div>

        {/* Search + category tabs */}
        <div className="px-5 py-3 border-b border-slate-100 space-y-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              autoFocus
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search templates…"
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/30"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {categories.map(cat => (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={
                  'rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                  (activeCategory === cat
                    ? 'bg-violet-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200')
                }
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Template grid */}
        <div className="flex-1 overflow-y-auto p-4">
          {filtered.length === 0 ? (
            <p className="text-center text-sm text-slate-400 py-12">
              No templates match your search.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {filtered.map(template => (
                <TemplateCard key={template.id} entry={template} locked={!canUseTemplate(plan, template)} onFreePlan={normalizePlan(plan) === 'free'} loading={loadingId === template.id} onPick={handlePick} onDelete={canManageTeam && template.category === TEAM ? deleteTeamTemplate : undefined} />
              ))}
            </div>
          )}
        </div>

        {/* Footer hint */}
        <div className="px-5 py-2 border-t border-slate-100 text-[10px] text-slate-400">
          Each card lists what you still need to connect. Messages and conditions already read from the trigger and earlier steps.
        </div>
        <SaveTemplateDialog open={saveOpen} onClose={() => setSaveOpen(false)} onSaved={() => { setReload(n => n + 1); setActiveCategory('Your team') }} />
        {lockedPick && <UpgradePrompt entry={catalog.find(t => t.id === lockedPick)!} onUpgrade={() => { setLockedPick(null); onClose(); navigate('upgrade') }} onCancel={() => setLockedPick(null)} />}
        {pending && <InsertChoice template={pending} onReplace={replaceCanvas} onAdd={addToCanvas} onCancel={() => setPending(null)} />}
      </div>
    </div>
  )
}

function TemplateCard({ entry, locked, onFreePlan, loading, onPick, onDelete }: { entry: TemplateCatalogEntry; locked: boolean; onFreePlan: boolean; loading: boolean; onPick: (t: TemplateCatalogEntry) => void; onDelete?: (t: TemplateCatalogEntry) => void }) {
  const freeTaste = onFreePlan && entry.premium && FREE_PREMIUM_TEMPLATE_IDS.includes(entry.id)
  return (
    <button
      type="button"
      onClick={() => onPick(entry)}
      disabled={loading}
      data-testid={locked ? 'template-card-locked' : 'template-card'}
      className={'group text-left rounded-lg border bg-white p-3 hover:shadow-md transition-all flex flex-col gap-2 ' + (locked ? 'border-amber-200 hover:border-amber-300' : 'border-slate-200 hover:border-violet-300')}
      title={locked ? `"${entry.name}" needs a Pro or Enterprise plan` : `Insert the "${entry.name}" template`}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800 group-hover:text-violet-700">{entry.name}</h3>
        <span className="flex items-center gap-1 shrink-0">
          {locked && <Lock className="h-3 w-3 text-amber-600" aria-label="Locked" data-testid="template-lock" />}
          {entry.premium && <span className="rounded-full bg-amber-100 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-amber-700" data-testid="template-premium">Premium</span>}
          {freeTaste && <span className="rounded-full bg-emerald-100 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-emerald-700" data-testid="template-free-try">Free to try</span>}
          <span className="text-[10px] text-slate-400">{entry.category}</span>
          {onDelete && (
            <span
              role="button"
              tabIndex={0}
              aria-label={`Delete ${entry.name}`}
              data-testid="template-delete"
              onClick={e => { e.stopPropagation(); onDelete(entry) }}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); onDelete(entry) } }}
              className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
            ><Trash2 className="h-3 w-3" /></span>
          )}
        </span>
      </div>
      <p className="text-[11px] text-slate-500 line-clamp-2">{entry.description}</p>
      <p className="text-[10px] text-slate-500" data-testid="template-needs">
        <span className="font-medium text-slate-600">Needs: </span>
        {entry.needs.length ? entry.needs.join(' · ') : 'nothing else'}
      </p>
      {/* Mini node preview — the first 5 step types as colored dots */}
      <div className="flex items-center gap-1 mt-auto">
        {entry.nodeTypes.map((type, i) => {
          const config = getNodeTypeConfig(type as Parameters<typeof getNodeTypeConfig>[0])
          return <span key={i} title={type} className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: config?.color ?? '#94a3b8' }} />
        })}
        {entry.nodeCount > 5 && <span className="text-[9px] text-slate-400 ml-1">+{entry.nodeCount - 5}</span>}
        <span className="ml-auto text-[10px] text-slate-400">
          {locked ? 'Upgrade to use' : loading ? 'Loading…' : `${entry.nodeCount} node${entry.nodeCount === 1 ? '' : 's'} · ${entry.edgeCount} edge${entry.edgeCount === 1 ? '' : 's'}`}
        </span>
      </div>
    </button>
  )
}

function UpgradePrompt({ entry, onUpgrade, onCancel }: { entry: TemplateCatalogEntry; onUpgrade: () => void; onCancel: () => void }) {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/80 p-6" data-testid="template-upgrade-prompt">
      <div role="alertdialog" aria-label="Upgrade required" className="w-full max-w-sm rounded-xl border border-amber-200 bg-white p-4 shadow-xl">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4 text-amber-600" />
          <h3 className="text-sm font-semibold text-slate-800">Upgrade to use this template</h3>
        </div>
        <p className="mt-2 text-xs text-slate-600">&ldquo;{entry.name}&rdquo; is a premium template. Pro and Enterprise plans unlock all premium templates. Free accounts can try {FREE_PREMIUM_TEMPLATE_IDS.length} of them.</p>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={onUpgrade} className="flex-1 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-600" data-testid="template-upgrade">See upgrade options</button>
          <button type="button" onClick={onCancel} className="rounded-lg px-3 py-2 text-xs text-slate-500 hover:bg-slate-50" data-testid="template-upgrade-cancel">Not now</button>
        </div>
      </div>
    </div>
  )
}

function InsertChoice({ template, onReplace, onAdd, onCancel }: { template: WorkflowTemplate; onReplace: (t: WorkflowTemplate) => void; onAdd: (t: WorkflowTemplate) => void; onCancel: () => void }) {
  const { steps, notes } = canvasContents(useAppStore.getState().workflowDefinition)
  const has = [steps ? `${steps} step${steps === 1 ? '' : 's'}` : '', notes ? `${notes} note${notes === 1 ? '' : 's'} or group${notes === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/80 p-6" data-testid="template-insert-choice">
      <div role="alertdialog" aria-label="Insert template" className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
        <h3 className="text-sm font-semibold text-slate-800">Insert &ldquo;{template.name}&rdquo;</h3>
        <p className="mt-1 text-xs text-slate-500">This canvas already has {has}.</p>
        <div className="mt-3 space-y-2">
          <button type="button" onClick={() => onAdd(template)} className="w-full rounded-lg bg-violet-600 px-3 py-2 text-left text-xs text-white hover:bg-violet-700" data-testid="template-add">
            <span className="font-semibold">Add to canvas</span>
            <span className="block text-[11px] text-violet-100">Place it below what is here. Nothing is removed.</span>
          </button>
          <button type="button" onClick={() => onReplace(template)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50" data-testid="template-replace">
            <span className="font-semibold">Replace everything</span>
            <span className="block text-[11px] text-slate-500">Clears the {has}. Undo (Ctrl+Z) brings them back.</span>
          </button>
          <button type="button" onClick={onCancel} className="w-full rounded-lg px-3 py-1.5 text-xs text-slate-500 hover:bg-slate-50" data-testid="template-cancel">Cancel</button>
        </div>
      </div>
    </div>
  )
}
