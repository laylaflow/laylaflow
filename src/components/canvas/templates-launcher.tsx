'use client'

/**
 * Workflow Templates Gallery host. It opens on OPEN_TEMPLATES_EVENT, sent by the ⋮ menu in the canvas top bar and
 * by the WelcomeModal. After a template is inserted, a "Finish setup" pill at the top of the canvas lists what is
 * still missing.
 */

import { useEffect, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { TemplatesGallery } from './templates-gallery'
import { TemplateSetupDialog } from './template-setup-dialog'
import { templateSetup } from '@/lib/template-insert'
import { useAppStore } from '@/lib/store'
import { OPEN_TEMPLATES_EVENT } from './welcome-modal'

export function TemplatesLauncher() {
  const [open, setOpen] = useState(false)
  const definition = useAppStore(s => s.workflowDefinition)
  const [setupOpen, setSetupOpen] = useState(false)
  // The Finish setup button appears once a template has been inserted, and goes away when nothing is missing.
  const [inserted, setInserted] = useState(false)
  const missing = inserted ? templateSetup(definition).length : 0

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
      {missing > 0 && (
        <button
          type="button"
          onClick={() => setSetupOpen(true)}
          data-testid="finish-setup"
          className="absolute top-4 left-1/2 z-20 -translate-x-1/2 hidden md:inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 shadow-sm transition-colors hover:bg-amber-100"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Finish setup ({missing})
        </button>
      )}
      <TemplatesGallery open={open} onClose={() => setOpen(false)} onInserted={() => { setInserted(true); setSetupOpen(true) }} />
      <TemplateSetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} />
    </>
  )
}
