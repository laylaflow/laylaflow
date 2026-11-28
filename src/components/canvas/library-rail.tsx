'use client'

/**
 * The library rail — LaylaFlow's quiet door to the step library.
 *
 * The canvas already has several ways to reach the step library, but every
 * one of them is a gesture you have to already know (double-click the pane,
 * right-click, hover a port chip) or a bare plus icon hiding in the top bar.
 * This slim pill sits on the canvas's left edge, visible by default, and
 * opens the same NodePicker as everything else — one library, one more
 * visible door. It carries no catalog of its own and keeps no open state:
 * calm by default, loud when summoned.
 */

import { Plus } from 'lucide-react'
import { OPEN_NODE_PICKER_EVENT } from '@/lib/canvas-events'

export function LibraryRail() {
  return (
    <button
      type="button"
      data-testid="library-rail"
      aria-label="Open the step library"
      title="Step library — every step type and integration, searchable"
      onClick={() => window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))}
      className="absolute left-3 top-1/2 z-10 flex -translate-y-1/2 items-center gap-1.5 rounded-full border border-slate-200 bg-white/95 px-2.5 py-1.5 text-[11px] font-medium text-slate-500 shadow-sm transition-colors hover:border-emerald-300 hover:text-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
    >
      <Plus className="h-3 w-3" />
      Steps
    </button>
  )
}
