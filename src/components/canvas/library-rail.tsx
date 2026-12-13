'use client'

/**
 * The library rail — LaylaFlow's quiet door to the step library.
 *
 * The rail sits on the canvas's left edge and opens the same NodePicker as
 * everything else. It carries no catalog of its own. A small switch on the
 * pill collapses it to a thin tab; the tab brings it back. The collapsed
 * state is local to the canvas session and resets to open on every load.
 */

import { useState } from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { OPEN_NODE_PICKER_EVENT } from '@/lib/canvas-events'

export function LibraryRail() {
  const [collapsed, setCollapsed] = useState(false)

  if (collapsed) {
    return (
      <button
        type="button"
        data-testid="library-rail-tab"
        aria-label="Show the step library"
        title="Show the step library"
        onClick={() => setCollapsed(false)}
        className="absolute left-0 top-1/2 z-10 flex h-12 w-5 -translate-y-1/2 items-center justify-center rounded-r-md border border-l-0 border-slate-200 bg-white/95 text-slate-500 shadow-sm transition-colors hover:border-emerald-300 hover:text-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
      >
        <ChevronRight className="h-3 w-3" />
      </button>
    )
  }

  return (
    <div className="absolute left-3 top-1/2 z-10 flex -translate-y-1/2 items-center rounded-full border border-slate-200 bg-white/95 text-[11px] font-medium text-slate-500 shadow-sm">
      <button
        type="button"
        data-testid="library-rail"
        aria-label="Open the step library"
        title="Step library — every step type and integration, searchable"
        onClick={() => window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))}
        className="flex items-center gap-1.5 rounded-full py-1.5 pl-2.5 pr-1.5 transition-colors hover:text-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
      >
        <Plus className="h-3 w-3" />
        Steps
      </button>
      <button
        type="button"
        data-testid="library-rail-hide"
        aria-label="Hide the step library"
        title="Hide the step library"
        onClick={() => setCollapsed(true)}
        className="mr-1 flex h-5 w-5 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
      >
        <ChevronLeft className="h-3 w-3" />
      </button>
    </div>
  )
}
