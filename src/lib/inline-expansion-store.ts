/**
 * Inline node expansion — state.
 *
 * Differentiator vs Zapier / Make / n8n / Workato / Tray / ActivePieces /
 * Retool: every one of those forces users to diagram on a canvas but
 * configure inside a separate vertical sidebar — a major context-switch.
 * LaylaFlow now lets users double-click a node to expand its
 * configuration inline on the canvas, with the same UI the sidebar would
 * show, mounted via the existing PropertyPanel component (no UI
 * duplication).
 *
 * Strictly additive: a tiny dedicated Zustand store. The main app store
 * is left untouched. The inline editor sets `selectedNodeId` on the
 * existing app store when expanding, so the existing PropertyPanel (and
 * therefore the inline editor) renders the right node's config.
 */

import { create } from 'zustand'

export interface InlineExpansionState {
  /** The node id currently expanded inline, or null. Only one node
   *  expands at a time, like a modal. */
  expandedNodeId: string | null
  /** Expand a node inline. */
  expand: (nodeId: string) => void
  /** Collapse the inline editor. Does not change selectedNodeId on the
   *  app store — the sidebar will keep showing whichever node was
   *  selected. */
  collapse: () => void
  /** Toggle expansion for a node. */
  toggle: (nodeId: string) => void
}

export const useInlineExpansionStore = create<InlineExpansionState>((set, get) => ({
  expandedNodeId: null,
  expand: (nodeId) => set({ expandedNodeId: nodeId }),
  collapse: () => set({ expandedNodeId: null }),
  toggle: (nodeId) => {
    const current = get().expandedNodeId
    if (current === nodeId) {
      set({ expandedNodeId: null })
    } else {
      set({ expandedNodeId: nodeId })
    }
  },
}))
