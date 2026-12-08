'use client'

/** Import workflow launcher: opened from the ⋮ menu in the canvas top bar. */

import { useEffect, useState } from 'react'
import { ImportWorkflowModal } from './import-workflow-modal'
import { OPEN_IMPORT_EVENT } from '@/lib/canvas-events'

/** Hosts the import dialog. It opens from the ⋮ menu in the canvas top bar. */
export function ImportLauncher() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(OPEN_IMPORT_EVENT, show)
    return () => window.removeEventListener(OPEN_IMPORT_EVENT, show)
  }, [])
  return <ImportWorkflowModal open={open} onClose={() => setOpen(false)} />
}
