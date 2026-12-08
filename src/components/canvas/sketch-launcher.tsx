'use client'

/**
 * Floating launcher for the sketch-to-workflow panel.
 *
 * The Sketch button in the canvas toolbar (and the phone "More" menu) toggles
 * the SketchPanel through TOGGLE_SKETCH_EVENT.
 */

import { useEffect, useState } from 'react'
import { SketchPanel } from './sketch-panel'
import { TOGGLE_SKETCH_EVENT } from './mobile-tools-menu'

export function SketchLauncher() {
  const [open, setOpen] = useState(false)
  // The canvas toolbar and the phone "More" menu open the panel through this event.
  useEffect(() => {
    const toggle = () => setOpen(previous => !previous)
    window.addEventListener(TOGGLE_SKETCH_EVENT, toggle)
    return () => window.removeEventListener(TOGGLE_SKETCH_EVENT, toggle)
  }, [])
  return (
    <>
      <SketchPanel open={open} onClose={() => setOpen(false)} />
    </>
  )
}
