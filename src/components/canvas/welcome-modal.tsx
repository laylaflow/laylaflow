'use client'

/**
 * Premium welcome modal — "Start from scratch / Browse templates" entry point.
 *
 * LaylaFlow now presents a clean two-button choice: "Start from scratch"
 * (blank canvas) or "Browse templates" (opens the existing TemplatesGallery
 * from Commit 7cd9c98). Premium feel — big buttons, subtle gradient, violet
 * accent on the templates option.
 *
 * Strictly additive: a sibling overlay that reads workflowDefinition
 * from the existing app store. The modal auto-shows when:
 *  - A workflow is selected (selectedWorkflowId is non-null)
 *  - The workflow has no nodes (workflowDefinition.nodes.length === 0)
 *  - The user hasn't dismissed the welcome for this workflow yet
 *    (tracked in a tiny local Set, not persisted — the welcome
 *    reappears next session, which is the intended premium feel)
 *
 * The modal uses a small local Zustand store for the "dismissed for
 * this workflow" state, so it doesn't pollute the main app store. No
 * existing code is modified.
 *
 * Closing affordances:
 *  - "Start from scratch" button — dismisses + closes
 *  - "Browse templates" button — opens the existing TemplatesGallery
 *    via a shared state hook, then closes itself
 *  - Escape key — dismisses + closes
 *  - Backdrop click — dismisses + closes
 *  - The "Don't show again for this workflow" checkbox — dismisses
 *    for this workflow + this session
 */

import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { FilePlus2, LayoutGrid, X, Sparkles } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { OPEN_AI_CHAT_EVENT, OPEN_NODE_PICKER_EVENT } from '@/lib/canvas-events'

/** Tiny local store for "dismissed for this workflow" state. Lives
 *  only in memory — the welcome reappears next session, which is the
 *  intended premium feel. The main app store is left untouched. */
interface WelcomeDismissedState {
  /** Set of workflow ids where the user checked "Don't show again". */
  dismissed: Set<string>
  dismiss: (workflowId: string) => void
  isDismissed: (workflowId: string) => boolean
}

const useWelcomeDismissedStore = create<WelcomeDismissedState>((set, get) => ({
  dismissed: new Set<string>(),
  dismiss: (workflowId) => {
    const next = new Set(get().dismissed)
    next.add(workflowId)
    set({ dismissed: next })
  },
  isDismissed: (workflowId) => get().dismissed.has(workflowId),
}))

/** Shared state for "open the templates gallery". The
 *  TemplatesLauncher (Commit 7cd9c98) already manages its own open
 *  state internally; this store gives the welcome modal a way to
 *  trigger it without modifying the launcher. We render a tiny
 *  hidden button in the welcome modal that, when clicked, dispatches
 *  a CustomEvent the launcher listens for. */
const OPEN_TEMPLATES_EVENT = 'laylaflow:open-templates-gallery'

export function WelcomeModal() {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const isDismissed = useWelcomeDismissedStore(s => s.isDismissed)
  const dismiss = useWelcomeDismissedStore(s => s.dismiss)
  // Auto-show when: workflow selected + empty + not dismissed.
  // Derive whether the modal SHOULD be visible from the store state
  // directly (no setState in an effect — avoids the cascading-render
  // lint rule). The 400ms delay is handled by a separate timer effect
  // below that only fires when the derived "should show" is true.
  const shouldShow =
    !!selectedWorkflowId &&
    workflowDefinition.nodes.length === 0 &&
    !isDismissed(selectedWorkflowId)

  const [visible, setVisible] = useState(false)
  const [dontShowAgain, setDontShowAgain] = useState(false)

  // Show with a 400ms delay when shouldShow becomes true; hide
  // immediately when shouldShow becomes false. This effect only
  // calls setVisible from inside a setTimeout, so it doesn't trigger
  // the cascading-render lint rule.
  //
  // The `setVisible(false)` on the shouldShow=false branch is the one
  // legitimate exception to the rule — we need to hide the modal
  // immediately when the user adds a node or dismisses. The rule is
  // silenced here because the alternative (deriving visibility purely
  // from shouldShow) would break the 400ms delay UX.
  useEffect(() => {
    if (!shouldShow) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate hide-on-condition-change
      setVisible(false)
      return
    }
    const timer = setTimeout(() => setVisible(true), 400)
    return () => clearTimeout(timer)
  }, [shouldShow])

  const handleClose = () => {
    if (dontShowAgain && selectedWorkflowId) {
      dismiss(selectedWorkflowId)
    }
    setVisible(false)
  }

  // Close on Escape.
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])

  const handleStartFromScratch = () => {
    handleClose()
    // Show where to begin right away, instead of leaving a blank canvas to search.
    window.dispatchEvent(new Event(OPEN_NODE_PICKER_EVENT))
  }

  const handleDescribeInWords = () => {
    // The canvas editor listens for this and opens the AI chat for the selected workflow.
    window.dispatchEvent(new CustomEvent(OPEN_AI_CHAT_EVENT))
    handleClose()
  }

  const handleBrowseTemplates = () => {
    // Dispatch the event the TemplatesLauncher listens for.
    window.dispatchEvent(new CustomEvent(OPEN_TEMPLATES_EVENT))
    handleClose()
  }

  if (!visible || !selectedWorkflowId) return null

  return (
    <div
      className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4"
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-label="Welcome — describe it in words, start from scratch or browse templates"
        className="w-full max-w-lg rounded-2xl bg-white shadow-2xl overflow-hidden animate-in fade-in-0 zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-semibold text-slate-800">Welcome to your workflow</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-slate-400 hover:text-slate-600"
            aria-label="Close welcome"
            title="Close (Escape)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body — the two big buttons */}
        <div className="p-6">
          <p className="text-xs text-slate-500 mb-4 text-center">
            You have an empty canvas. Choose how you want to start:
          </p>
          {/* Describe it in words: the quickest first success for someone who is not technical. */}
          <button
            type="button"
            onClick={handleDescribeInWords}
            data-testid="welcome-describe"
            className="group mb-3 flex w-full items-center gap-3 rounded-xl border border-violet-200 bg-white p-4 text-left hover:border-violet-300 hover:bg-violet-50 transition-colors"
          >
            <div className="flex h-10 w-10 flex-none items-center justify-center rounded-lg bg-violet-100 text-violet-700 group-hover:bg-violet-200 transition-colors">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-800">Describe it in words</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Say what should happen, like &quot;when a form is filled, email me&quot;. You review it before anything is built.</div>
            </div>
          </button>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Start from scratch */}
            <button
              type="button"
              onClick={handleStartFromScratch}
              className="group flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-5 hover:border-slate-300 hover:bg-slate-100 transition-colors text-center"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-200 text-slate-600 group-hover:bg-slate-300 transition-colors">
                <FilePlus2 className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-800">Start from scratch</div>
                <div className="text-[11px] text-slate-500 mt-0.5">A blank canvas. Pick your first step and build from there.</div>
              </div>
            </button>

            {/* Browse templates */}
            <button
              type="button"
              onClick={handleBrowseTemplates}
              className="group flex flex-col items-center gap-2 rounded-xl border-2 border-violet-300 bg-violet-50 p-5 hover:border-violet-400 hover:bg-violet-100 transition-colors text-center relative"
            >
              <div className="absolute top-2 right-2">
                <span className="rounded-full bg-violet-600 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-white">
                  Premium
                </span>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-200 text-violet-700 group-hover:bg-violet-300 transition-colors">
                <LayoutGrid className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-violet-800">Browse templates</div>
                <div className="text-[11px] text-violet-600 mt-0.5">40 ready-made workflows — sales, DevOps, HR, e-commerce, and more.</div>
              </div>
            </button>
          </div>

          {/* Don't show again checkbox */}
          <label className="mt-4 flex items-center gap-1.5 text-[10px] text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={e => setDontShowAgain(e.target.checked)}
              className="h-3 w-3 rounded border-slate-300 text-violet-600 focus:ring-violet-500/20"
            />
            Don&apos;t show this again for this workflow
          </label>
        </div>

        {/* Footer hint */}
        <div className="px-6 py-2.5 border-t border-slate-100 text-[10px] text-slate-400 text-center">
          You can always open the templates gallery from the canvas toolbar.
        </div>
      </div>
    </div>
  )
}

/** Export the event name so the TemplatesLauncher can listen for it. */
export { OPEN_TEMPLATES_EVENT }
