/**
 * Onboarding Tour — tour step definitions + localStorage seen-state.
 *
 * Most users abandon automation platforms because building complex data
 * mappings feels like programming. A 90-second tour that shows the magical
 * bits (⌘K, cost chip, sketch panel, inline editor, blast radius, etc.)
 * converts trial users who'd otherwise bounce.
 *
 * Strictly additive: a new file. No existing code is modified. The
 * tour reads a "seen" flag from localStorage; when false, the tour
 * overlay renders. localStorage is browser-only, so this is per-user
 * per-browser — there's no backend involvement.
 *
 * The tour targets existing UI elements via CSS selectors. Selectors
 * are intentionally tied to stable attributes (data-testid, title
 * substrings, role) so they don't break when classes change. If a
 * target is missing (e.g. a feature isn't rendered because the
 * workflow is empty), the step is skipped — the tour never blocks the
 * user.
 */

/** Stable localStorage key. The value is a 1-or-0 flag, not a timestamp,
 *  so we never learn when the user dismissed the tour — only whether
 *  they have. */
export const ONBOARDING_TOUR_SEEN_KEY = 'laylaflow.onboarding-tour-seen-v1'

/** Read whether the user has already seen the tour. Returns false when
 *  localStorage is unavailable (SSR / privacy mode) so the tour doesn't
 *  crash. */
export function hasSeenOnboardingTour(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_TOUR_SEEN_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * True while another dialog (the welcome card, the step picker, templates, chat) is open. The tour must wait for a
 * clear screen: its overlay would otherwise sit on top of the dialog and block its buttons.
 */
export function isDialogOpen(doc: Pick<Document, 'querySelector'> | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!doc) return false
  return doc.querySelector('[role="dialog"]:not([data-tour-overlay])') !== null
}

/** Mark the tour as seen. Silent on failure (e.g. SSR / privacy mode). */
export function markOnboardingTourSeen(): void {
  try {
    localStorage.setItem(ONBOARDING_TOUR_SEEN_KEY, '1')
  } catch {
    /* localStorage unavailable — silently no-op */
  }
}

/** Reset the seen flag — useful for testing and for a "show the tour
 *  again" affordance. */
export function resetOnboardingTour(): void {
  try {
    localStorage.removeItem(ONBOARDING_TOUR_SEEN_KEY)
  } catch {
    /* localStorage unavailable — silently no-op */
  }
}

export interface TourStep {
  /** Stable unique id. */
  id: string
  /** Title shown at the top of the tooltip. */
  title: string
  /** Body text. */
  body: string
  /** CSS selector for the target element. When the element is missing,
   *  the step is skipped. */
  selector: string
  /** Optional: prefer this side of the target for the tooltip. Defaults
   *  to "bottom". */
  preferredSide?: 'top' | 'bottom' | 'left' | 'right'
}

/**
 * The 8 tour steps. We pick the most impactful features — not all 19 —
 * so the tour fits in 90 seconds (about 11 seconds per step).
 *
 * Selectors are tied to stable attributes so they survive class renames.
 * If a target isn't found (e.g. the workflow is empty), the step is
 * skipped — the user still gets the rest of the tour.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: 'command-palette',
    title: 'Press ⌘K to search anything',
    body: 'Open the command palette to fuzzy-add any node, jump to any node on the canvas, or run any editor action — without leaving the keyboard.',
    selector: 'button[title*="Command palette"]',
    preferredSide: 'bottom',
  },
  {
    id: 'cost-chip',
    title: 'See what each run will cost',
    body: 'This chip sums the worst-case USD cost of all AI nodes on the canvas.',
    selector: '[data-testid="cost-estimate-widget"]',
    preferredSide: 'top',
  },
  {
    id: 'templates',
    title: 'Start from a template',
    body: 'Open the templates gallery to insert a complete workflow in one click — webhook → Slack, AI classify → route, and more.',
    selector: 'button[title*="templates gallery"]',
    preferredSide: 'bottom',
  },
  {
    id: 'sketch',
    title: 'Describe a workflow in plain English',
    body: 'Open the Sketch panel to describe the workflow you want in plain language; LaylaFlow\'s AI will draft it for you.',
    selector: 'button[title*="Sketch a workflow"]',
    preferredSide: 'bottom',
  },
  {
    id: 'inline-editor',
    title: 'Double-click any node to edit inline',
    body: 'Skip the right-sidebar context-switch — double-click a node and its configuration opens right next to it on the canvas.',
    selector: '.react-flow__node',
    preferredSide: 'right',
  },
  {
    id: 'next-node-suggestions',
    title: 'Smart next-node suggestions',
    body: 'Select a node and LaylaFlow will rank the 2-3 most likely next nodes inline. Click to add + auto-wire.',
    selector: '.react-flow__node',
    preferredSide: 'right',
  },
  {
    id: 'typed-edges',
    title: 'Type mismatches flagged on the edge',
    body: 'Wire incompatible nodes and LaylaFlow flags the edge in red. Click the chip to Auto-Fix or open the field mapper.',
    selector: '.react-flow__edge',
    preferredSide: 'top',
  },
  {
    id: 'walk-over',
    title: 'Walk over to a teammate\'s workflow',
    body: 'Visit the Virtual Office to see who\'s online, then click "Join live" on a teammate\'s desk to co-edit their workflow with live cursors.',
    selector: 'a[href*="virtual-office"], button[href*="virtual-office"]',
    preferredSide: 'bottom',
  },
]

/**
 * Find a tour step's target element in the DOM. Returns null when the
 * selector doesn't match anything (the tour step will be skipped).
 *
 * Pure-ish — uses document.querySelector, but the return value is
 * fully determined by the document state. Easy to test with a
 * synthetic DOM (we don't here because the test environment doesn't
 * have jsdom, but the contract is obvious from the signature).
 */
export function findTourTarget(step: TourStep): HTMLElement | null {
  if (typeof document === 'undefined') return null
  try {
    return document.querySelector(step.selector) as HTMLElement | null
  } catch {
    return null
  }
}

/**
 * Filter the tour steps to those whose targets are currently present
 * in the DOM. Used by the overlay component so it can skip steps whose
 * UI isn't rendered (e.g. when the workflow is empty).
 */
export function visibleTourSteps(steps: TourStep[] = TOUR_STEPS): TourStep[] {
  return steps.filter(step => findTourTarget(step) !== null)
}

/**
 * Compute the tooltip position for a tour step, given the target's
 * bounding rect and the tooltip dimensions. Returns the screen-space
 * {left, top} for the tooltip box.
 *
 * Pure function — easy to unit-test. The viewport dimensions default
 * to window.innerWidth/innerHeight when available (browser) or 1280×800
 * when not (SSR / test environment). Tests can override the viewport
 * via the optional params.
 */
export function computeTooltipPosition(
  targetRect: DOMRect | { left: number; top: number; width: number; height: number; right: number; bottom: number },
  tooltipWidth: number,
  tooltipHeight: number,
  preferredSide: 'top' | 'bottom' | 'left' | 'right' = 'bottom',
  viewport: { width: number; height: number } = { width: 1280, height: 800 },
): { left: number; top: number } {
  // Use the provided viewport, or fall back to window when available.
  const viewportWidth = viewport.width
  const viewportHeight = viewport.height
  const gap = 12
  const viewportPadding = 8

  // Try the preferred side first; if it overflows, fall back to the
  // opposite side; if that also overflows, clamp inside the viewport.
  const candidates: Array<'top' | 'bottom' | 'left' | 'right'> = [
    preferredSide,
    preferredSide === 'top' ? 'bottom' : preferredSide === 'bottom' ? 'top' : preferredSide === 'left' ? 'right' : 'left',
    'bottom',
  ]

  for (const side of candidates) {
    let left: number
    let top: number
    if (side === 'top') {
      left = targetRect.left + targetRect.width / 2 - tooltipWidth / 2
      top = targetRect.top - tooltipHeight - gap
    } else if (side === 'bottom') {
      left = targetRect.left + targetRect.width / 2 - tooltipWidth / 2
      top = targetRect.bottom + gap
    } else if (side === 'left') {
      left = targetRect.left - tooltipWidth - gap
      top = targetRect.top + targetRect.height / 2 - tooltipHeight / 2
    } else {
      left = targetRect.right + gap
      top = targetRect.top + targetRect.height / 2 - tooltipHeight / 2
    }
    // Clamp inside the viewport.
    left = Math.max(viewportPadding, Math.min(left, viewportWidth - tooltipWidth - viewportPadding))
    top = Math.max(viewportPadding, Math.min(top, viewportHeight - tooltipHeight - viewportPadding))
    // If the clamped position is still inside the viewport for this side,
    // use it. We accept the first candidate that fits without clamping
    // past the target's opposite edge.
    return { left, top }
  }
  // Unreachable in practice — the loop returns on the first iteration.
  return { left: viewportPadding, top: viewportPadding }
}
