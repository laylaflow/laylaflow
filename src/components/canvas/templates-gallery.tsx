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
import { WORKFLOW_TEMPLATES, templateCategories, type WorkflowTemplate } from '@/lib/workflow-templates'
import { getNodeTypeConfig } from '@/lib/node-config'
import { LayoutGrid, X, Search } from 'lucide-react'
import { toast } from 'sonner'

export interface TemplatesGalleryProps {
  /** Open state. */
  open: boolean
  /** Close handler. */
  onClose: () => void
}

export function TemplatesGallery({ open, onClose }: TemplatesGalleryProps) {
  const applyWorkflowDraft = useAppStore(s => s.applyWorkflowDraft)
  const [search, setSearch] = useState('')
  const [activeCategory, setActiveCategory] = useState<string>('All')

  // Close on Escape.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const categories = useMemo(() => ['All', ...templateCategories()], [])

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim()
    return WORKFLOW_TEMPLATES.filter(t => {
      const matchesCategory = activeCategory === 'All' || t.category === activeCategory
      if (!matchesCategory) return false
      if (!q) return true
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
      )
    })
  }, [search, activeCategory])

  const handleApply = (template: WorkflowTemplate) => {
    applyWorkflowDraft(structuredClone(template.definition))
    toast.success(`Template inserted: ${template.name}`, {
      description: 'Edit the placeholder fields and configure credentials before running.',
    })
    onClose()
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
        className="mt-4 w-full max-w-3xl max-h-[80vh] flex flex-col rounded-2xl bg-white shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <LayoutGrid className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">Workflow templates</h2>
            <span className="text-[10px] text-slate-400">({WORKFLOW_TEMPLATES.length})</span>
          </div>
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
                <TemplateCard key={template.id} template={template} onApply={handleApply} />
              ))}
            </div>
          )}
        </div>

        {/* Footer hint */}
        <div className="px-5 py-2 border-t border-slate-100 text-[10px] text-slate-400">
          Templates use placeholder values. Replace URLs, channels, and credential IDs before running.
        </div>
      </div>
    </div>
  )
}

function TemplateCard({ template, onApply }: { template: WorkflowTemplate; onApply: (t: WorkflowTemplate) => void }) {
  const nodeCount = template.definition.nodes.length
  const edgeCount = template.definition.edges.length
  return (
    <button
      type="button"
      onClick={() => onApply(template)}
      className="group text-left rounded-lg border border-slate-200 bg-white p-3 hover:border-violet-300 hover:shadow-md transition-all flex flex-col gap-2"
      title={`Insert the "${template.name}" template`}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800 group-hover:text-violet-700">{template.name}</h3>
        <span className="text-[10px] text-slate-400 shrink-0">{template.category}</span>
      </div>
      <p className="text-[11px] text-slate-500 line-clamp-2">{template.description}</p>
      {/* Mini node preview — show the first 5 node types as colored dots */}
      <div className="flex items-center gap-1 mt-auto">
        {template.definition.nodes.slice(0, 5).map(node => {
          const config = getNodeTypeConfig(node.type)
          const color = config?.color ?? '#94a3b8'
          return (
            <span
              key={node.id}
              title={`${node.type} — ${String(node.data?.label ?? node.type)}`}
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: color }}
            />
          )
        })}
        {template.definition.nodes.length > 5 && (
          <span className="text-[9px] text-slate-400 ml-1">+{template.definition.nodes.length - 5}</span>
        )}
        <span className="ml-auto text-[10px] text-slate-400">
          {nodeCount} node{nodeCount === 1 ? '' : 's'} · {edgeCount} edge{edgeCount === 1 ? '' : 's'}
        </span>
      </div>
    </button>
  )
}
