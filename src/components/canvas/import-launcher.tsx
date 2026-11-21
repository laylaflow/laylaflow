/**
 * Import workflow launcher — a button in the canvas toolbar that
 * opens the import modal.
 *
 * Strictly additive.
 */

import { useState } from 'react'
import { Upload } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { ImportWorkflowModal } from './import-workflow-modal'

export function ImportLauncher() {
  const [open, setOpen] = useState(false)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!selectedWorkflowId}
        title={selectedWorkflowId ? 'Import a workflow from another workflow tool' : 'Select a workflow first'}
        className="absolute bottom-3 right-56 z-20 hidden md:flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 transition-colors"
      >
        <Upload className="w-3.5 h-3.5" />
        Import
      </button>
      <ImportWorkflowModal open={open} onClose={() => setOpen(false)} />
    </>
  )
}
