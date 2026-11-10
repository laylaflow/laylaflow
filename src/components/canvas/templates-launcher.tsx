'use client'

/**
 * Workflow Templates Gallery — toolbar launcher.
 *
 * Strictly additive: a small floating button rendered alongside the
 * existing canvas toolbar. Clicking it opens the TemplatesGallery
 * sibling component. No existing UI is modified.
 */

import { useState } from 'react'
import { LayoutGrid } from 'lucide-react'
import { TemplatesGallery } from './templates-gallery'
import { useAppStore } from '@/lib/store'

export function TemplatesLauncher() {
  const [open, setOpen] = useState(false)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!selectedWorkflowId}
        title={selectedWorkflowId ? 'Open the workflow templates gallery' : 'Select a workflow first'}
        className="absolute top-12 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs shadow-sm transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <LayoutGrid className="w-3.5 h-3.5 text-violet-600" />
        Templates
      </button>
      <TemplatesGallery open={open} onClose={() => setOpen(false)} />
    </>
  )
}
