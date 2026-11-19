import { isSafeNodeToReplay } from './execution-retry-policy'

/**
 * Only local, deterministic transforms may share a fan-out wave. External
 * writes, provider reads with mutable remote state, delays, loops, waits,
 * approvals and child workflows remain sequential.
 */
const PARALLEL_PURE_TYPES = new Set([
  'formula',
  'transform',
  'set_variable',
  'condition',
  'merge',
])

export const DEFAULT_PURE_NODE_CONCURRENCY = 4
export const MAX_PURE_NODE_CONCURRENCY = 8

export function pureNodeConcurrency(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PURE_NODE_CONCURRENCY
  if (!/^[1-8]$/.test(raw.trim())) return DEFAULT_PURE_NODE_CONCURRENCY
  return Math.min(MAX_PURE_NODE_CONCURRENCY, Math.max(1, Number(raw)))
}

export function isParallelPureNode(nodeType: unknown, input: unknown): boolean {
  const type = String(nodeType || '')
  return PARALLEL_PURE_TYPES.has(type) && isSafeNodeToReplay({ node_type: type, input })
}
