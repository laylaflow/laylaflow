'use client'

/**
 * Workflow Doctor launcher button.
 *
 * Opened from the ⋮ menu in the canvas top bar.
 */

import { useEffect, useState } from 'react'
import { WorkflowDoctorModal } from './workflow-doctor-modal'
import { OPEN_DOCTOR_EVENT } from '@/lib/canvas-events'

/** Hosts the Workflow Doctor. It opens from the ⋮ menu in the canvas top bar. */
export function DoctorLauncher() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(OPEN_DOCTOR_EVENT, show)
    return () => window.removeEventListener(OPEN_DOCTOR_EVENT, show)
  }, [])
  return <WorkflowDoctorModal open={open} onClose={() => setOpen(false)} />
}
