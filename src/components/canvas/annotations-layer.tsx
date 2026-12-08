'use client'

import { useCallback, useRef, useState } from 'react'
import { ViewportPortal, useReactFlow, useViewport } from '@xyflow/react'
import { ChevronDown, ChevronRight, Palette, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { findFreeNodePosition } from '@/lib/canvas-graph'
import {
  addAnnotation, annotationsOf, bridgesForFolded, carriedMembers, collapseGroup, COLLAPSED_PILL, cycleColor, expandGroup, frameAround, makeFrame, makeNote, MAX_ANNOTATIONS,
  MIN_FRAME, MIN_NOTE, moveAnnotation, removeAnnotation, updateAnnotation,
} from '@/lib/annotations'
import type { WorkflowAnnotation, WorkflowDefinition } from '@/lib/types'

const COLORS: Record<string, { bg: string; border: string; ink: string; tint: string }> = {
  yellow: { bg: '#fef9c3', border: '#facc15', ink: '#713f12', tint: 'rgba(250,204,21,0.08)' },
  blue: { bg: '#dbeafe', border: '#60a5fa', ink: '#1e3a8a', tint: 'rgba(96,165,250,0.08)' },
  green: { bg: '#dcfce7', border: '#4ade80', ink: '#14532d', tint: 'rgba(74,222,128,0.08)' },
  pink: { bg: '#fce7f3', border: '#f472b6', ink: '#831843', tint: 'rgba(244,114,182,0.08)' },
  violet: { bg: '#ede9fe', border: '#a78bfa', ink: '#4c1d95', tint: 'rgba(167,139,250,0.08)' },
  slate: { bg: '#f1f5f9', border: '#94a3b8', ink: '#1e293b', tint: 'rgba(148,163,184,0.08)' },
}
const palette = (name: string) => COLORS[name] ?? COLORS.yellow

/** Write a definition change as one store update, so it is one undo step. */
function commit(change: (definition: WorkflowDefinition) => WorkflowDefinition) {
  const store = useAppStore.getState()
  useAppStore.setState({ workflowDefinition: change(store.workflowDefinition), isDirty: true })
}

/** Actions for the toolbar and command palette. Call inside the React Flow provider. */
export function useAnnotationActions() {
  const { screenToFlowPosition, getNodes } = useReactFlow()
  const centre = useCallback(() => {
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    return screenToFlowPosition(pane ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 })
  }, [screenToFlowPosition])

  const addNote = useCallback(() => {
    const list = annotationsOf(useAppStore.getState().workflowDefinition)
    if (list.length >= MAX_ANNOTATIONS) { toast.error(`A workflow can hold up to ${MAX_ANNOTATIONS} notes and groups`); return }
    const at = centre()
    commit(def => {
      // Nearest empty spot, so a new note never lands on top of a step or another note.
      const obstacles = [...def.nodes, ...annotationsOf(def).filter(a => a.kind === 'note').map(a => ({ position: { x: a.x, y: a.y } }))]
      return addAnnotation(def, makeNote(findFreeNodePosition(obstacles, { x: at.x - 110, y: at.y - 65 }), annotationsOf(def)))
    })
  }, [centre])

  /** A note beside one step (right-click → Add note), in the nearest free spot to its right. */
  const addNoteNextTo = useCallback((nodeId: string) => {
    const list = annotationsOf(useAppStore.getState().workflowDefinition)
    if (list.length >= MAX_ANNOTATIONS) { toast.error(`A workflow can hold up to ${MAX_ANNOTATIONS} notes and groups`); return }
    const target = getNodes().find(node => node.id === nodeId)
    if (!target) return
    const start = { x: target.position.x + (target.measured?.width ?? 180) + 40, y: target.position.y }
    commit(def => {
      const obstacles = [...def.nodes, ...annotationsOf(def).filter(a => a.kind === 'note').map(a => ({ position: { x: a.x, y: a.y } }))]
      return addAnnotation(def, makeNote(findFreeNodePosition(obstacles, start), annotationsOf(def)))
    })
  }, [getNodes])

  /** A note exactly where the canvas was right-clicked (flow coordinates). */
  const addNoteAt = useCallback((at: { x: number; y: number }) => {
    const list = annotationsOf(useAppStore.getState().workflowDefinition)
    if (list.length >= MAX_ANNOTATIONS) { toast.error(`A workflow can hold up to ${MAX_ANNOTATIONS} notes and groups`); return }
    commit(def => {
      const obstacles = [...def.nodes, ...annotationsOf(def).filter(a => a.kind === 'note').map(a => ({ position: { x: a.x, y: a.y } }))]
      return addAnnotation(def, makeNote(findFreeNodePosition(obstacles, at), annotationsOf(def)))
    })
  }, [])

  /** Wrap the selected steps in a frame, or drop an empty frame in the middle of the view. */
  const addGroup = useCallback(() => {
    const list = annotationsOf(useAppStore.getState().workflowDefinition)
    if (list.length >= MAX_ANNOTATIONS) { toast.error(`A workflow can hold up to ${MAX_ANNOTATIONS} notes and groups`); return }
    const selected = getNodes().filter(node => node.selected)
    const boxes = selected.map(node => ({ id: node.id, position: node.position, width: node.measured?.width, height: node.measured?.height }))
    const around = frameAround(boxes)
    const at = centre()
    commit(def => addAnnotation(def, makeFrame(around ?? { x: at.x - 190, y: at.y - 130, width: 380, height: 260 }, annotationsOf(def))))
  }, [centre, getNodes])

  return { addNote, addGroup, addNoteNextTo, addNoteAt }
}

type Gesture = { mode: 'move' | 'resize'; startX: number; startY: number; dx: number; dy: number; members: string[]; base: Record<string, { x: number; y: number }> }

function AnnotationView({ annotation }: { annotation: WorkflowAnnotation }) {
  const { zoom } = useViewport()
  const { getNodes, setNodes } = useReactFlow()
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const gestureRef = useRef<Gesture | null>(null)
  // The draft is only valid for the saved text it was typed over; a saved change (undo, another editor) replaces it.
  const [draft, setDraft] = useState({ base: annotation.text, value: annotation.text })
  const text = draft.base === annotation.text ? draft.value : annotation.text
  const setText = (value: string) => setDraft({ base: annotation.text, value })
  const isGroup = annotation.kind === 'group'
  const colors = palette(annotation.color)

  const begin = (mode: Gesture['mode'], event: React.PointerEvent) => {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    let members: string[] = []
    const base: Gesture['base'] = {}
    if (mode === 'move' && isGroup) {
      const nodes = getNodes()
      members = carriedMembers(annotation, nodes.map(n => ({ id: n.id, position: n.position, width: n.measured?.width, height: n.measured?.height })))
      for (const node of nodes) if (members.includes(node.id)) base[node.id] = { ...node.position }
    }
    const next: Gesture = { mode, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0, members, base }
    gestureRef.current = next
    setGesture(next)
  }

  const track = (event: React.PointerEvent) => {
    const current = gestureRef.current
    if (!current) return
    const dx = (event.clientX - current.startX) / zoom, dy = (event.clientY - current.startY) / zoom
    const next = { ...current, dx, dy }
    gestureRef.current = next
    setGesture(next)
    // Carried steps follow the frame live; the store is written once, when the drag ends.
    if (current.mode === 'move' && current.members.length) {
      setNodes(nodes => nodes.map(node => current.base[node.id] ? { ...node, position: { x: current.base[node.id].x + dx, y: current.base[node.id].y + dy } } : node))
    }
  }

  const finish = () => {
    const current = gestureRef.current
    gestureRef.current = null
    setGesture(null)
    if (!current || (Math.abs(current.dx) < 1 && Math.abs(current.dy) < 1)) return
    if (current.mode === 'move') {
      const sizes = Object.fromEntries(getNodes().map(n => [n.id, { width: n.measured?.width, height: n.measured?.height }]))
      commit(def => moveAnnotation(def, annotation.id, current.dx, current.dy, sizes))
    } else {
      commit(def => updateAnnotation(def, annotation.id, { width: annotation.width + current.dx, height: annotation.height + current.dy }))
    }
  }

  const moving = gesture?.mode === 'move'
  const resizing = gesture?.mode === 'resize'
  const min = isGroup ? MIN_FRAME : MIN_NOTE
  const width = resizing ? Math.max(min.width, annotation.width + gesture.dx) : annotation.width
  const height = resizing ? Math.max(min.height, annotation.height + gesture.dy) : annotation.height
  const x = moving ? annotation.x + gesture.dx : annotation.x
  const y = moving ? annotation.y + gesture.dy : annotation.y
  const saveText = () => { if (text !== annotation.text) commit(def => updateAnnotation(def, annotation.id, { text })) }

  const sizesNow = () => Object.fromEntries(getNodes().map(n => [n.id, { width: n.measured?.width, height: n.measured?.height }]))
  const fold = () => {
    const members = carriedMembers({ ...annotation, collapsed: false }, getNodes().map(n => ({ id: n.id, position: n.position, width: n.measured?.width, height: n.measured?.height })))
    if (members.length === 0) { toast.error('Move some steps inside this group first, then fold it'); return }
    commit(def => collapseGroup(def, annotation.id, sizesNow()))
  }
  const foldedCount = annotation.members?.length ?? 0

  const controls = (
    <div className="nodrag nopan flex shrink-0 items-center gap-0.5" onPointerDown={event => event.stopPropagation()}>
      {isGroup && !annotation.collapsed && (
        <button type="button" aria-label="Fold group" title="Fold this group into one small box" data-testid="annotation-fold" className="rounded p-0.5 hover:bg-black/10" onClick={fold}>
          <ChevronDown className="h-3 w-3" />
        </button>
      )}
      <button type="button" aria-label="Change colour" data-testid="annotation-color" className="rounded p-0.5 hover:bg-black/10" onClick={() => commit(def => updateAnnotation(def, annotation.id, { color: cycleColor(annotation.color) }))}><Palette className="h-3 w-3" /></button>
      <button type="button" aria-label={isGroup ? 'Delete group' : 'Delete note'} data-testid="annotation-delete" className="rounded p-0.5 hover:bg-black/10" onClick={() => commit(def => removeAnnotation(def, annotation.id))}><X className="h-3 w-3" /></button>
    </div>
  )

  if (isGroup && annotation.collapsed) {
    return (
      <div
        data-testid="annotation-group-folded"
        data-annotation-id={annotation.id}
        className="pointer-events-auto absolute flex items-center gap-1 rounded-lg shadow-sm"
        style={{ left: x, top: y, width: COLLAPSED_PILL.width, height: COLLAPSED_PILL.height, background: colors.bg, border: `1.5px solid ${colors.border}`, color: colors.ink }}
      >
        <button
          type="button" aria-label="Expand group" title="Show the steps in this group" data-testid="annotation-expand"
          className="nodrag nopan ml-1 shrink-0 rounded p-0.5 hover:bg-black/10"
          onPointerDown={event => event.stopPropagation()}
          onClick={() => commit(def => expandGroup(def, annotation.id))}
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
        <div
          className="nodrag nopan flex min-w-0 flex-1 cursor-grab touch-none items-center gap-1.5 active:cursor-grabbing"
          onPointerDown={event => begin('move', event)} onPointerMove={track} onPointerUp={finish} onPointerCancel={finish}
        >
          <span className="min-w-0 flex-1 select-none truncate text-xs font-semibold">{annotation.text || 'Group'}</span>
          <span className="shrink-0 select-none rounded-full bg-black/10 px-1.5 text-[10px] font-medium">{foldedCount} {foldedCount === 1 ? 'step' : 'steps'}</span>
        </div>
        {controls}
      </div>
    )
  }

  return (
    <div
      data-testid={isGroup ? 'annotation-group' : 'annotation-note'}
      data-annotation-id={annotation.id}
      className={`absolute rounded-lg ${isGroup ? 'pointer-events-none' : 'pointer-events-auto shadow-md'}`}
      style={{ left: x, top: y, width, height, background: isGroup ? colors.tint : colors.bg, border: `${isGroup ? '1.5px dashed' : '1px solid'} ${colors.border}`, color: colors.ink }}
    >
      <div
        data-testid="annotation-header"
        className="nodrag nopan pointer-events-auto flex h-7 cursor-grab touch-none items-center gap-1 rounded-t-lg px-1.5 active:cursor-grabbing"
        style={{ background: isGroup ? 'transparent' : 'rgba(0,0,0,0.04)' }}
        onPointerDown={event => begin('move', event)} onPointerMove={track} onPointerUp={finish} onPointerCancel={finish}
      >
        {isGroup ? (
          <input
            aria-label="Group title" data-testid="annotation-title" value={text} maxLength={120} placeholder="Group"
            className="nodrag nopan min-w-0 w-2/5 cursor-text bg-transparent text-xs font-semibold outline-none"
            onPointerDown={event => event.stopPropagation()} onChange={event => setText(event.target.value)} onBlur={saveText}
          />
        ) : <span className="flex-1 select-none text-[10px] font-semibold uppercase tracking-wide opacity-60">Note</span>}
        {isGroup && <span className="flex-1" />}
        {controls}
      </div>
      {!isGroup && (
        <textarea
          aria-label="Note text" data-testid="annotation-text" value={text} maxLength={2000} placeholder="Write a note"
          className="nodrag nopan nowheel absolute inset-x-0 bottom-0 top-7 w-full resize-none bg-transparent p-2 text-xs leading-snug outline-none"
          onChange={event => setText(event.target.value)} onBlur={saveText}
        />
      )}
      <div
        data-testid="annotation-resize" aria-label="Resize"
        className="nodrag nopan pointer-events-auto absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize touch-none"
        style={{ background: `linear-gradient(135deg, transparent 50%, ${colors.border} 50%)`, borderBottomRightRadius: 8 }}
        onPointerDown={event => begin('resize', event)} onPointerMove={track} onPointerUp={finish} onPointerCancel={finish}
      />
    </div>
  )
}

/** Sticky notes and group frames, drawn in flow coordinates so they pan and zoom with the canvas. */
export function AnnotationsLayer() {
  const annotations = useAppStore(s => s.workflowDefinition.annotations)
  const definition = useAppStore(s => s.workflowDefinition)
  const { getNodes } = useReactFlow()
  if (!annotations || annotations.length === 0) return null
  const sizes = Object.fromEntries(getNodes().map(n => [n.id, { width: n.measured?.width, height: n.measured?.height }]))
  const bridges = annotations.some(a => a.collapsed) ? bridgesForFolded(definition, sizes) : []
  return (
    <ViewportPortal>
      {bridges.length > 0 && (
        <svg data-testid="folded-bridges" width={1} height={1} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}>
          {bridges.map(bridge => {
            const dx = Math.max(30, Math.abs(bridge.to.x - bridge.from.x) / 2)
            return <path key={bridge.key} d={`M ${bridge.from.x} ${bridge.from.y} C ${bridge.from.x + dx} ${bridge.from.y}, ${bridge.to.x - dx} ${bridge.to.y}, ${bridge.to.x} ${bridge.to.y}`} fill="none" stroke="#94a3b8" strokeWidth={1.75} strokeDasharray="4 4" strokeLinecap="round" />
          })}
        </svg>
      )}
      {/* Frames first so notes always sit on top of them. */}
      {[...annotations.filter(a => a.kind === 'group'), ...annotations.filter(a => a.kind === 'note')].map(annotation => <AnnotationView key={annotation.id} annotation={annotation} />)}
    </ViewportPortal>
  )
}
