'use client'

/**
 * Onboarding Tour overlay — spotlight + tooltip + next/skip.
 *
 * Most users abandon automation platforms because building complex data
 * mappings feels like programming. A 90-second tour that shows the magical
 * bits converts trial users who'd otherwise bounce.
 *
 * Strictly additive: a sibling overlay that reads the tour steps from
 * src/lib/onboarding-tour.ts, shows a spotlight on the current step's
 * target, and a tooltip with Next / Skip buttons. localStorage marks
 * the tour as seen so it only shows once per browser.
 *
 * Auto-shows on mount when the user hasn't seen the tour yet AND the
 * canvas has at least one workflow selected. Skips steps whose target
 * UI isn't currently rendered (e.g. cost chip when there are no AI
 * nodes).
 *
 * Closing affordances:
 *  - Skip button (marks the tour as seen)
 *  - Finish (last step's Next button — marks the tour as seen)
 *  - Escape key (marks the tour as seen)
 */

import { useEffect, useMemo, useState } from 'react'
import {
  visibleTourSteps,
  findTourTarget,
  computeTooltipPosition,
  hasSeenOnboardingTour,
  isDialogOpen,
  markOnboardingTourSeen,
} from '@/lib/onboarding-tour'
import { useAppStore } from '@/lib/store'
import { X, ChevronRight, ChevronLeft, Sparkles } from 'lucide-react'

const TOOLTIP_WIDTH = 320
const TOOLTIP_HEIGHT = 200

export function OnboardingTourOverlay() {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const [active, setActive] = useState(false)
  const [index, setIndex] = useState(0)
  const [, setTick] = useState(0)

  // Auto-show when: not seen + a workflow is selected + no dialog is open. While the welcome card or the step picker
  // is open the tour waits and checks again, so it never covers a button the user needs to press.
  useEffect(() => {
    if (hasSeenOnboardingTour()) return
    if (!selectedWorkflowId) return
    const timer = setInterval(() => {
      if (isDialogOpen()) return
      if (visibleTourSteps().length > 0) {
        clearInterval(timer)
        setActive(true)
        setIndex(0)
      }
    }, 600)
    return () => clearInterval(timer)
  }, [selectedWorkflowId])

  // Re-render on pan/zoom + DOM updates so the spotlight stays aligned.
  useEffect(() => {
    if (!active) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [active])

  // Escape closes + marks seen.
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        markOnboardingTourSeen()
        setActive(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  // Compute the visible steps; the current index may exceed the
  // visible count if a step was skipped after the tour started. Cap.
  const visibleSteps = useMemo(() => visibleTourSteps(), [active, index])
  if (!active || visibleSteps.length === 0) return null
  const safeIndex = Math.min(index, visibleSteps.length - 1)
  const step = visibleSteps[safeIndex]
  const target = findTourTarget(step)

  // If the current step's target vanished mid-tour (e.g. user deleted
  // the last node), skip forward to the next visible step.
  if (!target) {
    if (safeIndex < visibleSteps.length - 1) {
      // Trigger a state update on next render.
      setTimeout(() => setIndex(safeIndex + 1), 0)
    } else {
      // No more steps — finish.
      setTimeout(() => {
        markOnboardingTourSeen()
        setActive(false)
      }, 0)
    }
    return null
  }

  const targetRect = target.getBoundingClientRect()
  const tooltipPos = computeTooltipPosition(
    targetRect,
    TOOLTIP_WIDTH,
    TOOLTIP_HEIGHT,
    step.preferredSide ?? 'bottom',
  )
  const isLast = safeIndex === visibleSteps.length - 1

  const handleNext = () => {
    if (isLast) {
      markOnboardingTourSeen()
      setActive(false)
    } else {
      setIndex(safeIndex + 1)
    }
  }
  const handlePrev = () => {
    if (safeIndex > 0) setIndex(safeIndex - 1)
  }
  const handleSkip = () => {
    markOnboardingTourSeen()
    setActive(false)
  }

  return (
    <>
      {/* Spotlight: dim everything except the target. We use a 4-piece
          overlay so the spotlight hole is precisely the target's rect.
          pointer-events-auto on the dimmed area catches outside clicks
          (we treat outside click as Skip); pointer-events-none on the
          hole so the user can still interact with the target. */}
      <div className="fixed inset-0 z-[60] pointer-events-none">
        {/* Top dim */}
        <div
          className="absolute bg-slate-900/50 pointer-events-auto"
          style={{ left: 0, top: 0, width: '100%', height: targetRect.top }}
          onClick={handleSkip}
        />
        {/* Bottom dim */}
        <div
          className="absolute bg-slate-900/50 pointer-events-auto"
          style={{ left: 0, top: targetRect.bottom, width: '100%', height: `calc(100% - ${targetRect.bottom}px)` }}
          onClick={handleSkip}
        />
        {/* Left dim */}
        <div
          className="absolute bg-slate-900/50 pointer-events-auto"
          style={{ left: 0, top: targetRect.top, width: targetRect.left, height: targetRect.height }}
          onClick={handleSkip}
        />
        {/* Right dim */}
        <div
          className="absolute bg-slate-900/50 pointer-events-auto"
          style={{ left: targetRect.right, top: targetRect.top, width: `calc(100% - ${targetRect.right}px)`, height: targetRect.height }}
          onClick={handleSkip}
        />
        {/* Spotlight ring on the target */}
        <div
          className="absolute rounded-md ring-2 ring-violet-500 ring-offset-2 ring-offset-slate-900/50 pointer-events-none"
          style={{
            left: targetRect.left,
            top: targetRect.top,
            width: targetRect.width,
            height: targetRect.height,
          }}
        />
      </div>

      {/* Tooltip */}
      <div
        role="dialog"
        data-tour-overlay=""
        aria-label={`Onboarding tour: ${step.title}`}
        data-testid="onboarding-tour-tooltip"
        className="fixed z-[70] rounded-lg border border-slate-200 bg-white p-3 shadow-2xl flex flex-col gap-2 animate-in fade-in-0 zoom-in-95 duration-150"
        style={{ left: tooltipPos.left, top: tooltipPos.top, width: TOOLTIP_WIDTH }}
      >
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-violet-500" />
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
              Tour · {safeIndex + 1} of {visibleSteps.length}
            </span>
          </div>
          <button
            type="button"
            onClick={handleSkip}
            className="text-slate-400 hover:text-slate-600"
            aria-label="Skip tour"
            title="Skip the tour (you can re-trigger it from settings later)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Title + body */}
        <div>
          <h3 className="text-sm font-semibold text-slate-800">{step.title}</h3>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">{step.body}</p>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between mt-auto pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={handlePrev}
            disabled={safeIndex === 0}
            className="inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ChevronLeft className="h-3 w-3" /> Back
          </button>
          <span className="text-[10px] text-slate-400">
            Press <kbd className="px-1 rounded border border-slate-200 bg-slate-50">Esc</kbd> to skip
          </span>
          <button
            type="button"
            onClick={handleNext}
            className="inline-flex items-center gap-0.5 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-700 transition-colors"
          >
            {isLast ? 'Finish' : 'Next'}
            {isLast ? <Sparkles className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        </div>
      </div>
    </>
  )
}

