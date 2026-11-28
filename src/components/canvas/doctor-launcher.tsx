'use client'

/**
 * Workflow Doctor launcher button.
 *
 * Strictly additive: a small floating button rendered alongside the
 * existing canvas toolbar. Clicking it opens the WorkflowDoctorModal.
 */

import { useState } from 'react'
import { Stethoscope } from 'lucide-react'
import { WorkflowDoctorModal } from './workflow-doctor-modal'
import { useAppStore } from '@/lib/store'

export function DoctorLauncher() {
  const [open, setOpen] = useState(false)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!selectedWorkflowId}
        title={selectedWorkflowId ? 'Run the Workflow Doctor: scan for problems and suggest fixes' : 'Select a workflow first'}
        className="absolute bottom-3 right-3 z-20 hidden md:flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs text-violet-700 shadow-sm hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-40 transition-colors"
      >
        <Stethoscope className="w-3.5 h-3.5" />
        Doctor
      </button>
      <WorkflowDoctorModal open={open} onClose={() => setOpen(false)} />
    </>
  )
}
