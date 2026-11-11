'use client'

/**
 * Workflow Templates Gallery — toolbar launcher.
 *
 * Strictly additive: a small floating button rendered alongside the
 * existing canvas toolbar. Clicking it opens the TemplatesGallery
 * sibling component. No existing UI is modified.
 *
 * The launcher also listens for the OPEN_TEMPLATES_EVENT from the
 * WelcomeModal (Commit 29) so the welcome modal can open the gallery
 * without modifying the launcher's existing click handler.
 */

import { useEffect, useState } from 'react'
import { LayoutGrid } from 'lucide-react'
import { TemplatesGallery } from './templates-gallery'
import { useAppStore } from '@/lib/store'
import { OPEN_TEMPLATES_EVENT } from './welcome-modal'

export function TemplatesLauncher() {
  const [open, setOpen] = useState(false)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)

  // Listen for the WelcomeModal's "Browse templates" event so the
  // welcome modal can open the gallery. Strictly additive — this
  // effect is new; the existing click handler above is unchanged.
  useEffect(() => {
    const handler = () => setOpen(true)
    window.addEventListener(OPEN_TEMPLATES_EVENT, handler)
    return () => window.removeEventListener(OPEN_TEMPLATES_EVENT, handler)
  }, [])

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!selectedWorkflowId}
        title={selectedWorkflowId ? 'Open the workflow templates gallery' : 'Select a workflow first'}
        className="absolute top-12 left-1/2 -translate-x-1/2 z-20 hidden md:inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs shadow-sm transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <LayoutGrid className="w-3.5 h-3.5 text-violet-600" />
        Templates
      </button>
      <TemplatesGallery open={open} onClose={() => setOpen(false)} />
    </>
  )
}
