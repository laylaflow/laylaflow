'use client'

/**
 * Floating launcher for the sketch-to-workflow panel.
 *
 * Strictly additive: a small floating button rendered alongside the canvas
 * toolbar. Toggling it opens/closes the SketchPanel sibling component. No
 * existing UI is modified.
 */

import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { SketchPanel } from './sketch-panel'
import { useAppStore } from '@/lib/store'
import { cn } from '@/lib/utils'

export function SketchLauncher() {
  const [open, setOpen] = useState(false)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(open => !open)}
        disabled={!selectedWorkflowId}
        title={selectedWorkflowId ? 'Sketch a workflow from a plain-language description' : 'Select a workflow first'}
        className={cn(
          'absolute top-3 right-3 z-20 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs shadow-sm transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-40',
          open
            ? 'border-violet-300 bg-violet-50 text-violet-700'
            : 'border-slate-200 bg-white/95 text-slate-700 hover:bg-slate-50',
        )}
      >
        <Sparkles className="w-3.5 h-3.5" />
        Sketch
      </button>
      <SketchPanel open={open} onClose={() => setOpen(false)} />
    </>
  )
}
