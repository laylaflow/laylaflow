/**
 * How one step points at another, and how to keep those pointers correct when
 * steps are copied under new ids.
 *
 * Two forms exist at run time (verified in the engine):
 *   - expressions index the run context by step id: $["step-id"].field
 *   - templates start a path with it: {{ step-id.field }}
 *
 * A pinned sample is data, not settings, so it is never read or rewritten.
 * Pure functions.
 */

const BRACKET = /\[\s*(["'])((?:(?!\1)[^\\])*)\1\s*\]/g
const TEMPLATE = /\{\{([^{}]+?)\}\}/g
// In {{ path }} only the first segment names a step (after an optional "context."); later segments are
// field names, which can coincide with a step id ({{ webhook.trigger.email }} next to a step called "email").
const TEMPLATE_STEP = /^(\s*(?:context\.)?)([A-Za-z0-9_-]+)/
const MAX_DEPTH = 20

function mapStrings(value: unknown, change: (text: string) => string, depth = 0): unknown {
  if (depth > MAX_DEPTH) return value
  if (typeof value === 'string') return change(value)
  if (Array.isArray(value)) return value.map(item => mapStrings(item, change, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = key === 'pinned' ? item : mapStrings(item, change, depth + 1)
    return out
  }
  return value
}

function visitStrings(value: unknown, visit: (text: string) => void, depth = 0): void {
  if (depth > MAX_DEPTH) return
  if (typeof value === 'string') { visit(value); return }
  if (Array.isArray(value)) { for (const item of value) visitStrings(item, visit, depth + 1); return }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) if (key !== 'pinned') visitStrings(item, visit, depth + 1)
  }
}

/** Candidate step ids mentioned in a node's settings, only those present in `known`. */
export function referencedNodeIds(data: Record<string, unknown>, known: ReadonlySet<string>): Set<string> {
  const found = new Set<string>()
  visitStrings(data, text => {
    for (const match of text.matchAll(BRACKET)) if (known.has(match[2])) found.add(match[2])
    for (const body of text.matchAll(TEMPLATE)) {
      const step = TEMPLATE_STEP.exec(body[1])?.[2]
      if (step && known.has(step)) found.add(step)
    }
  })
  return found
}

/** Rewrite references to the steps in `idMap` (old id to new id). Returns a new object. */
export function remapNodeReferences<T extends Record<string, unknown>>(data: T, idMap: ReadonlyMap<string, string>): T {
  if (idMap.size === 0) return data
  return mapStrings(data, text => {
    let next = text.replace(BRACKET, (whole, quote: string, id: string) => (idMap.has(id) ? `[${quote}${idMap.get(id)}${quote}]` : whole))
    next = next.replace(TEMPLATE, (whole, body: string) => `{{${body.replace(TEMPLATE_STEP, (_whole, lead: string, id: string) => `${lead}${idMap.get(id) ?? id}`)}}}`)
    return next
  }) as T
}
