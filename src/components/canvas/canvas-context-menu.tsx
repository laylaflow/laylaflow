'use client'

/**
 * Right-click menu for the workflow canvas (nodes and connections), the way
 * Make and n8n offer it: Edit, Rename, Duplicate, Copy, Delete. It is a plain
 * positioned menu controlled by the canvas, so the actions reuse the canvas's
 * own copy / paste / delete code and one Undo restores any of them.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ClipboardPaste, Copy, CopyPlus, Maximize2, Pencil, Plus, Power, PowerOff, SquarePen, StickyNote, Trash2, Unlink } from 'lucide-react'
import { clampMenuPosition } from '@/lib/canvas-context-menu'

export type CanvasContextMenuState =
  | { kind: 'node'; id: string; label: string; x: number; y: number; canDisable: boolean; disabled: boolean; ids: string[] }
  | { kind: 'edge'; id: string; x: number; y: number }
  | { kind: 'pane'; x: number; y: number; canPaste: boolean }

export interface CanvasContextMenuProps {
  menu: CanvasContextMenuState | null
  onClose: () => void
  onEdit: (nodeId: string) => void
  onRename: (nodeId: string, label: string) => void
  onDuplicate: (nodeId: string) => void
  onCopy: (nodeId: string) => void
  onAddNote: (nodeId: string) => void
  onToggleDisabled: (nodeId: string, disabled: boolean) => void
  /** Right-click on one of several selected steps: act on the whole selection. */
  onBulk: (action: 'duplicate' | 'copy' | 'delete' | 'disable' | 'enable', ids: string[]) => void
  onPaneAddStep: (at: { x: number; y: number }) => void
  onPaneAddNote: (at: { x: number; y: number }) => void
  onPanePaste: () => void
  onPaneFitView: () => void
  /** Screen point -> canvas coordinates, so a step or note lands where the menu was opened. */
  toFlowPosition: (point: { x: number; y: number }) => { x: number; y: number }
  onDeleteNode: (nodeId: string) => void
  onDeleteEdge: (edgeId: string) => void
}

const ITEM = 'flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none'

export function CanvasContextMenu({ menu, onClose, onEdit, onRename, onDuplicate, onCopy, onAddNote, onToggleDisabled, onBulk, onPaneAddStep, onPaneAddNote, onPanePaste, onPaneFitView, toFlowPosition, onDeleteNode, onDeleteEdge }: CanvasContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [menuStamp, setMenuStamp] = useState(menu)

  // Reset the rename state whenever a different menu opens. Adjusting during
  // render (not in an effect) keeps this synchronous with the menu identity
  // and avoids a cascading committed render.
  if (menu !== menuStamp) {
    setMenuStamp(menu)
    setRenaming(false)
    setDraft(menu && menu.kind === 'node' ? menu.label : '')
    setPosition(null)
  }

  // Measure the mounted menu and clamp it inside the viewport. The rAF
  // defers the state update out of the synchronous effect body; the menu
  // stays hidden (visibility) until a clamped position exists.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return
    const frame = requestAnimationFrame(() => {
      const rect = ref.current?.getBoundingClientRect()
      if (!rect || !menu) return
      setPosition(clampMenuPosition(menu.x, menu.y, { width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight }))
    })
    return () => cancelAnimationFrame(frame)
  }, [menu, renaming])

  useEffect(() => {
    if (!menu) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    const onPointer = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) onClose() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('resize', onClose)
    window.addEventListener('wheel', onClose, { passive: true })
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('wheel', onClose)
    }
  }, [menu, onClose])

  if (!menu) return null
  const run = (action: () => void) => () => { action(); onClose() }

  return (
    <div
      ref={ref} role="menu" data-testid="canvas-context-menu" aria-label={menu.kind === 'node' ? 'Step actions' : menu.kind === 'edge' ? 'Connection actions' : 'Canvas actions'}
      onContextMenu={event => event.preventDefault()}
      style={{ position: 'fixed', left: position?.left ?? menu.x, top: position?.top ?? menu.y, visibility: position ? 'visible' : 'hidden' }}
      className="z-50 w-52 rounded-lg border border-slate-200 bg-white p-1 shadow-xl"
    >
      {menu.kind === 'pane' ? (
        <>
          <button type="button" role="menuitem" data-testid="context-pane-add-step" className={ITEM} onClick={run(() => onPaneAddStep(toFlowPosition({ x: menu.x, y: menu.y })))}><Plus className="h-3.5 w-3.5" />Add step here</button>
          <button type="button" role="menuitem" data-testid="context-pane-add-note" className={ITEM} onClick={run(() => onPaneAddNote(toFlowPosition({ x: menu.x, y: menu.y })))}><StickyNote className="h-3.5 w-3.5" />Add note here</button>
          <button type="button" role="menuitem" data-testid="context-pane-paste" disabled={!menu.canPaste} className={`${ITEM} disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent`} onClick={run(onPanePaste)}><ClipboardPaste className="h-3.5 w-3.5" />Paste</button>
          <div className="my-1 h-px bg-slate-100" />
          <button type="button" role="menuitem" data-testid="context-pane-fit" className={ITEM} onClick={run(onPaneFitView)}><Maximize2 className="h-3.5 w-3.5" />Fit workflow to view</button>
        </>
      ) : menu.kind === 'edge' ? (
        <button type="button" role="menuitem" data-testid="context-delete-edge" className={`${ITEM} text-red-600 hover:bg-red-50`} onClick={run(() => onDeleteEdge(menu.id))}>
          <Unlink className="h-3.5 w-3.5" />Delete connection
        </button>
      ) : renaming ? (
        <form
          className="p-1.5"
          onSubmit={event => {
            event.preventDefault()
            const label = draft.trim()
            if (label) onRename(menu.id, label.slice(0, 120))
            onClose()
          }}
        >
          <label htmlFor="context-rename-input" className="mb-1 block text-[10px] font-medium text-slate-500">Step name</label>
          <input
            id="context-rename-input" data-testid="context-rename-input" autoFocus value={draft} maxLength={120}
            onChange={event => setDraft(event.target.value)}
            className="w-full rounded border border-slate-300 px-2 py-1 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
          />
          <p className="mt-1 text-[10px] text-slate-400">Enter to save, Esc to cancel</p>
        </form>
      ) : menu.ids.length > 1 ? (
        <>
          <p className="px-2.5 py-1 text-[10px] font-medium text-slate-400" data-testid="context-multi-count">{menu.ids.length} steps selected</p>
          <button type="button" role="menuitem" data-testid="context-multi-duplicate" className={ITEM} onClick={run(() => onBulk('duplicate', menu.ids))}><CopyPlus className="h-3.5 w-3.5" />Duplicate {menu.ids.length} steps</button>
          <button type="button" role="menuitem" data-testid="context-multi-copy" className={ITEM} onClick={run(() => onBulk('copy', menu.ids))}><Copy className="h-3.5 w-3.5" />Copy {menu.ids.length} steps</button>
          {menu.canDisable && (
            <button type="button" role="menuitem" data-testid="context-multi-toggle-disabled" className={ITEM} onClick={run(() => onBulk(menu.disabled ? 'enable' : 'disable', menu.ids))}>
              {menu.disabled ? <Power className="h-3.5 w-3.5" /> : <PowerOff className="h-3.5 w-3.5" />}{menu.disabled ? 'Enable' : 'Disable'} {menu.ids.length} steps
            </button>
          )}
          <div className="my-1 h-px bg-slate-100" />
          <button type="button" role="menuitem" data-testid="context-multi-delete" className={`${ITEM} text-red-600 hover:bg-red-50`} onClick={run(() => onBulk('delete', menu.ids))}><Trash2 className="h-3.5 w-3.5" />Delete {menu.ids.length} steps</button>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" data-testid="context-edit" className={ITEM} onClick={run(() => onEdit(menu.id))}><SquarePen className="h-3.5 w-3.5" />Edit settings</button>
          <button type="button" role="menuitem" data-testid="context-rename" className={ITEM} onClick={() => setRenaming(true)}><Pencil className="h-3.5 w-3.5" />Rename</button>
          <div className="my-1 h-px bg-slate-100" />
          <button type="button" role="menuitem" data-testid="context-duplicate" className={ITEM} onClick={run(() => onDuplicate(menu.id))}><CopyPlus className="h-3.5 w-3.5" />Duplicate</button>
          <button type="button" role="menuitem" data-testid="context-copy" className={ITEM} onClick={run(() => onCopy(menu.id))}><Copy className="h-3.5 w-3.5" />Copy</button>
          <button type="button" role="menuitem" data-testid="context-add-note" className={ITEM} onClick={run(() => onAddNote(menu.id))}><StickyNote className="h-3.5 w-3.5" />Add note</button>
          {menu.canDisable && (
            <button type="button" role="menuitem" data-testid="context-toggle-disabled" className={ITEM} onClick={run(() => onToggleDisabled(menu.id, !menu.disabled))}>
              {menu.disabled ? <Power className="h-3.5 w-3.5" /> : <PowerOff className="h-3.5 w-3.5" />}{menu.disabled ? 'Enable step' : 'Disable step'}
            </button>
          )}
          <div className="my-1 h-px bg-slate-100" />
          <button type="button" role="menuitem" data-testid="context-delete" className={`${ITEM} text-red-600 hover:bg-red-50`} onClick={run(() => onDeleteNode(menu.id))}><Trash2 className="h-3.5 w-3.5" />Delete</button>
        </>
      )}
    </div>
  )
}
