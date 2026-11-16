/**
 * Data pinning — freeze a node's output for repeated testing without
 * re-calling external APIs.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * How it works (same as n8n's data pinning):
 *  1. The user runs a workflow once to get real data from each node.
 *  2. The user clicks "Pin data" on a node to freeze its output.
 *  3. Subsequent test runs use the pinned data instead of making live
 *     API calls to that node's connector.
 *  4. This saves API calls, rate limits, and tokens. It also ensures
 *     consistent test data for debugging.
 *
 * Storage: pinned data is stored in the workflow definition's JSONB,
 * inside the node's data field as `data.__pinnedOutput`. This way it
 * travels with the workflow when exported, and doesn't need a new
 * DB table.
 *
 * The execution engine can check for `__pinnedOutput` before calling
 * a connector and return the pinned data instead. This is an
 * opt-in feature — existing code that doesn't check for pinned data
 * is not modified.
 */

/** The key used to store pinned output inside a node's data field. */
export const PINNED_OUTPUT_KEY = '__pinnedOutput'

/** The key used to store when the data was pinned (ISO timestamp). */
export const PINNED_AT_KEY = '__pinnedAt'

/** Maximum size of pinned data (100 KB per node). */
export const MAX_PINNED_DATA_BYTES = 100 * 1024

/** Check whether a node has pinned output data. */
export function hasPinnedOutput(nodeData: Record<string, unknown>): boolean {
  const pinned = nodeData[PINNED_OUTPUT_KEY]
  return pinned !== undefined && pinned !== null
}

/** Get the pinned output data for a node, or null if not pinned. */
export function getPinnedOutput(nodeData: Record<string, unknown>): unknown {
  return nodeData[PINNED_OUTPUT_KEY] ?? null
}

/**
 * Pin output data on a node. Returns a new data object with the
 * pinned data + timestamp added. Pure function — does not mutate.
 *
 * Returns { data, error } — error is set if the data is too large.
 */
export function pinNodeOutput(
  nodeData: Record<string, unknown>,
  output: unknown,
): { data: Record<string, unknown>; error?: string } {
  const json = JSON.stringify(output)
  if (Buffer.byteLength(json, 'utf8') > MAX_PINNED_DATA_BYTES) {
    return {
      data: nodeData,
      error: `Pinned data exceeds ${MAX_PINNED_DATA_BYTES / 1024} KB limit. The node output is too large to pin.`,
    }
  }
  return {
    data: {
      ...nodeData,
      [PINNED_OUTPUT_KEY]: output,
      [PINNED_AT_KEY]: new Date().toISOString(),
    },
  }
}

/**
 * Unpin (remove) the pinned output data from a node. Returns a new
 * data object with the pinned data removed. Pure function.
 */
export function unpinNodeOutput(nodeData: Record<string, unknown>): Record<string, unknown> {
  const result = { ...nodeData }
  delete result[PINNED_OUTPUT_KEY]
  delete result[PINNED_AT_KEY]
  return result
}

/**
 * Check whether the execution engine should use pinned data for a node
 * instead of calling the connector. Returns the pinned output if
 * available, or null if the node is not pinned.
 *
 * This is the function the execution engine would call before
 * dispatching to a connector:
 *   const pinned = shouldUsePinnedData(node.data)
 *   if (pinned !== null) return { data: pinned, status: 'success' }
 *   // ... else call the actual connector
 */
export function shouldUsePinnedData(nodeData: Record<string, unknown>): unknown {
  if (!hasPinnedOutput(nodeData)) return null
  return getPinnedOutput(nodeData)
}

/**
 * Summarize the pin status across a workflow's nodes. Used by the
 * canvas overlay to render pin badges.
 */
export function summarizePins(definition: { nodes: Array<{ id: string; data: Record<string, unknown> }> }): {
  pinnedNodeIds: string[]
  totalPinned: number
} {
  const pinnedNodeIds: string[] = []
  for (const node of definition.nodes) {
    if (hasPinnedOutput(node.data)) {
      pinnedNodeIds.push(node.id)
    }
  }
  return {
    pinnedNodeIds,
    totalPinned: pinnedNodeIds.length,
  }
}

/**
 * Format the pinned timestamp for display. Pure function.
 */
export function formatPinnedAt(nodeData: Record<string, unknown>): string {
  const at = nodeData[PINNED_AT_KEY]
  if (typeof at !== 'string') return ''
  try {
    return new Date(at).toLocaleString()
  } catch {
    return ''
  }
}
