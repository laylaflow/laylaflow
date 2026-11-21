'use client'

import { useCallback, useEffect, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { createCanvasClipboard, instantiateCanvasClipboard } from '@/lib/canvas-editing'
import { countDroppedConnections, findUnknownSnippetNodeTypes, freeOffset, MAX_SNIPPET_NODES, type Snippet, type SnippetSummary } from '@/lib/snippets'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/** Shared, organization-wide groups of steps: save the selected steps, or insert a saved group. */
export function SnippetsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { getNodes, setNodes, screenToFlowPosition } = useReactFlow()
  const [items, setItems] = useState<SnippetSummary[] | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selectedCount, setSelectedCount] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const response = await api.get<SnippetSummary[]>('/api/v1/snippets')
      if (!response.success) throw new Error(response.error)
      setItems(response.data ?? [])
    } catch { setItems([]); toast.error('Could not load snippets') }
  }, [])

  useEffect(() => {
    if (!open) return
    setSelectedCount(getNodes().filter(node => node.selected).length)
    setConfirmDelete(null)
    void load()
  }, [open, load, getNodes])

  const save = async () => {
    const definition = useAppStore.getState().workflowDefinition
    const selectedIds = getNodes().filter(node => node.selected).map(node => node.id)
    if (!selectedIds.length) return
    const clip = createCanvasClipboard(definition, selectedIds, useAppStore.getState().selectedWorkflowId ?? undefined)
    // The API only accepts step types this build knows; say so clearly before it rejects with a validation error.
    const unknownTypes = findUnknownSnippetNodeTypes(clip.nodes)
    if (unknownTypes.length) {
      toast.error('Some selected steps cannot be saved as a snippet', { description: `Step types this LaylaFlow build does not know: ${unknownTypes.join(', ')}. Remove or replace those steps and try again.`, duration: 9000 })
      return
    }
    setBusy('save')
    try {
      const response = await api.post<SnippetSummary>('/api/v1/snippets', { name, description, nodes: clip.nodes, edges: clip.edges })
      if (!response.success) throw new Error(response.error)
      const dropped = countDroppedConnections(clip.nodes)
      toast.success(`Saved "${name.trim()}" for your organization`)
      if (clip.outsideRefs?.length) toast.warning('Some saved steps read from steps that are not in the snippet', { description: `${clip.outsideRefs.slice(0, 3).map(ref => ref.label).join(', ')}. Those references will point at nothing once inserted.`, duration: 9000 })
      if (dropped) toast.info(`${dropped} saved connection${dropped === 1 ? ' was' : 's were'} left out`, { description: 'Pick the connection again after inserting.', duration: 9000 })
      setName(''); setDescription('')
      await load()
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save snippet') }
    finally { setBusy(null) }
  }

  const insert = async (summary: SnippetSummary) => {
    setBusy(summary.id)
    try {
      const response = await api.get<Snippet>(`/api/v1/snippets/${encodeURIComponent(summary.id)}`)
      if (!response.success || !response.data) throw new Error(!response.success ? response.error : 'Snippet not found')
      // Compatibility check against the stored payload: a saved snippet can outlive a step type.
      const unknownTypes = findUnknownSnippetNodeTypes(response.data.nodes)
      if (unknownTypes.length) toast.warning('Some steps in this snippet are not available', { description: `Step types this LaylaFlow build does not know: ${unknownTypes.join(', ')}. Those steps will not run; remove or replace them after inserting.`, duration: 9000 })
      const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
      const centre = screenToFlowPosition(pane ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 })
      const current = useAppStore.getState().workflowDefinition
      const cloned = instantiateCanvasClipboard({ nodes: response.data.nodes, edges: response.data.edges }, freeOffset(current.nodes, response.data.nodes, centre))
      useAppStore.getState().applyWorkflowDraft({ ...current, nodes: [...current.nodes, ...cloned.nodes], edges: [...current.edges, ...cloned.edges] })
      const fresh = new Set(cloned.nodes.map(node => node.id))
      window.requestAnimationFrame(() => setNodes(existing => existing.map(node => ({ ...node, selected: fresh.has(node.id) }))))
      toast.success(`Inserted "${summary.name}" (${cloned.nodes.length} step${cloned.nodes.length === 1 ? '' : 's'})`)
      onOpenChange(false)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not insert snippet') }
    finally { setBusy(null) }
  }

  const remove = async (summary: SnippetSummary) => {
    setBusy(summary.id)
    try {
      const response = await api.delete(`/api/v1/snippets/${encodeURIComponent(summary.id)}`)
      if (!response.success) throw new Error(response.error)
      setConfirmDelete(null)
      await load()
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not delete snippet') }
    finally { setBusy(null) }
  }

  const canSave = selectedCount > 0 && selectedCount <= MAX_SNIPPET_NODES && name.trim().length > 0 && busy === null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg" data-testid="snippets-panel">
        <DialogHeader>
          <DialogTitle>Snippets</DialogTitle>
          <DialogDescription>Reusable groups of steps, shared with everyone in your organization.</DialogDescription>
        </DialogHeader>

        <section className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
          <p className="text-xs font-semibold text-slate-700">Save selected steps</p>
          {selectedCount === 0
            ? <p data-testid="snippet-none-selected" className="text-[11px] text-slate-500">Select the steps on the canvas first (hold Ctrl or Cmd to pick several), then reopen this window.</p>
            : <p className="text-[11px] text-slate-500">{selectedCount} step{selectedCount === 1 ? '' : 's'} selected{selectedCount > MAX_SNIPPET_NODES ? `. A snippet holds up to ${MAX_SNIPPET_NODES}.` : '. Saved connections, pinned samples and secret-looking values are left out.'}</p>}
          <Input aria-label="Snippet name" data-testid="snippet-name" placeholder="Name, for example Retry with backoff" maxLength={100} value={name} onChange={event => setName(event.target.value)} />
          <Input aria-label="Snippet description" placeholder="What it does (optional)" maxLength={500} value={description} onChange={event => setDescription(event.target.value)} />
          <Button size="sm" className="h-8 w-full text-xs" disabled={!canSave} onClick={save} data-testid="snippet-save">
            {busy === 'save' ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : <Plus className="mr-1.5 h-3 w-3" />}Save as snippet
          </Button>
        </section>

        <section className="space-y-1.5">
          <p className="text-xs font-semibold text-slate-700">Saved snippets</p>
          {items === null && <p className="text-[11px] text-slate-500">Loading…</p>}
          {items?.length === 0 && <p data-testid="snippet-empty" className="text-[11px] text-slate-500">Nothing saved yet.</p>}
          {items?.map(item => (
            <div key={item.id} data-testid="snippet-item" className="flex items-center gap-2 rounded-lg border border-slate-200 p-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-slate-800">{item.name}</p>
                <p className="truncate text-[10px] text-slate-500">v{item.content_version ?? 1} · {item.node_count} step{item.node_count === 1 ? '' : 's'}{item.description ? ` · ${item.description}` : ''}</p>
              </div>
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy !== null} onClick={() => insert(item)} data-testid="snippet-insert">{busy === item.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Insert'}</Button>
              {confirmDelete === item.id
                ? <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={busy !== null} onClick={() => remove(item)} data-testid="snippet-confirm-delete">Delete?</Button>
                : <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Delete ${item.name}`} onClick={() => setConfirmDelete(item.id)} data-testid="snippet-delete"><Trash2 className="h-3.5 w-3.5 text-slate-500" /></Button>}
            </div>
          ))}
        </section>
      </DialogContent>
    </Dialog>
  )
}
