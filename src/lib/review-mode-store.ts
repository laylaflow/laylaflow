/**
 * Review mode store — tracks the base definition the reviewer is
 * comparing against, plus an active flag.
 *
 * Strictly additive: a small dedicated Zustand store. The main app store
 * is left untouched. The reviewer picks a base version from the existing
 * workflowVersions store (already exposed for the History dropdown);
 * this store just remembers which one is active.
 */

import { create } from 'zustand'
import type { WorkflowDefinition } from '@/lib/types'

export interface ReviewModeState {
  /** When false, no review overlay is rendered. */
  active: boolean
  /** The base definition the head is being compared against. */
  base: WorkflowDefinition | null
  /** Free-form label for the base (e.g. "v3 · 2 days ago"). */
  baseLabel: string
  /** Start a review session. */
  start: (base: WorkflowDefinition, label: string) => void
  /** End the review session. */
  stop: () => void
}

export const useReviewModeStore = create<ReviewModeState>((set) => ({
  active: false,
  base: null,
  baseLabel: '',
  start: (base, label) => set({ active: true, base, baseLabel: label }),
  stop: () => set({ active: false, base: null, baseLabel: '' }),
}))
