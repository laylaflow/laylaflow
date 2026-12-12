import { safeEval } from './safe-evaluator'
import { lookupPath } from './workflow-template'
import type { NodeExecutor, NodeExecutorOutput } from './node-executors/types'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}
function readPath(value: unknown, path: string): unknown {
  return path ? path.split('.').reduce<unknown>((current, key) => current && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined, value) : value
}
const BRACED_REFERENCE = /^\{\{\s*([^{}]+?)\s*\}\}$/
const PLAIN_CONTEXT_PATH = /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+|\[\d+\])*$/

/**
 * Accepts every form a dataset can arrive in:
 *  - an array or object already resolved from a {{...}} reference (the engine resolves those first),
 *  - a {{...}} reference written as text,
 *  - a plain context path such as `sourceA` or `a.records` (the canvas placeholder form),
 *  - a full expression evaluated by the safe evaluator.
 */
function resolveDatasetValue(expression: unknown, context: Record<string, unknown>, side: string): unknown {
  if (expression && typeof expression === 'object') return expression
  if (typeof expression !== 'string' || !expression.trim()) throw new Error(`Dataset ${side} is required. Enter an expression that returns an array.`)
  const text = expression.trim()
  const braced = text.match(BRACED_REFERENCE)
  const path = braced ? braced[1] : text
  if (PLAIN_CONTEXT_PATH.test(path)) return lookupPath(path, context)
  return safeEval(text, context)
}

function resolveDataset(expression: unknown, context: Record<string, unknown>, side: string): unknown[] {
  const value = resolveDatasetValue(expression, context, side)
  const rows = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).records)
    ? (value as Record<string, unknown>).records as unknown[]
    : value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).items)
      ? (value as Record<string, unknown>).items as unknown[] : null
  if (!rows) throw new Error(`Dataset ${side} must resolve to an array (or an object with records/items).`)
  if (rows.length > 100_000) throw new Error(`Dataset ${side} exceeds the 100,000 record safety limit.`)
  return rows
}

/** Pure, bounded comparison. Duplicate keys are matched one-to-one, preserving source order. */
export const dataCompareExecutor: NodeExecutor = {
  type: 'data_compare',
  async execute({ node, context }): Promise<NodeExecutorOutput> {
    const started = Date.now()
    try {
      const left = resolveDataset(node.data.left, context, 'A')
      const right = resolveDataset(node.data.right, context, 'B')
      const keyField = typeof node.data.keyField === 'string' ? node.data.keyField.trim().slice(0, 200) : ''
      const keyOf = (item: unknown) => canonical(keyField ? readPath(item, keyField) : item)
      const buckets = new Map<string, unknown[]>()
      for (const item of right) { const key = keyOf(item); const bucket = buckets.get(key) ?? []; bucket.push(item); buckets.set(key, bucket) }
      const onlyA: unknown[] = [], same: unknown[] = []
      for (const item of left) { const bucket = buckets.get(keyOf(item)); if (bucket?.length) { bucket.shift(); same.push(item) } else onlyA.push(item) }
      const onlyB = Array.from(buckets.values()).flat()
      return { output: { onlyA, same, onlyB, countA: left.length, countB: right.length, matchedCount: same.length, onlyACount: onlyA.length, onlyBCount: onlyB.length, sameCount: same.length }, durationMs: Date.now() - started }
    } catch (error) {
      return { output: {}, error: { message: error instanceof Error ? error.message : 'Dataset comparison failed.', code: 'DATA_COMPARE_INVALID_INPUT', retryable: false }, durationMs: Date.now() - started }
    }
  },
}
