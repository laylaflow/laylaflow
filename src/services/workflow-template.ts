import { isBlockedPathSegment } from '@/lib/template-path'
import { deriveWorkflowStoreContext } from './workflow-context'
import { evaluateWorkflowExpression, isPlainPlaceholderPath } from './workflow-expression'
const MAX_TEMPLATE_DEPTH = 20
const MAX_TEMPLATE_STRING_LENGTH = 200_000
const NEVER_INTERPOLATE_KEYS = /^(?:credentialId|credential_id|apiKey|api_key|access_token|refresh_token|authorization|base_url|pinned|note)$/i

export { isBlockedPathSegment }

/**
 * Split a template path into its parts. Plain paths split on dots exactly as before. A part that is not a
 * simple word (a column called "Post date") can be written in quotes and brackets: a.b["Post date"].c
 */
export function splitTemplatePath(path: string): string[] | null {
  const text = path.trim()
  if (!text.includes('[')) return text.split('.').filter(Boolean)
  const parts: string[] = []
  const token = /\s*(?:\.?([^.\[\]"'\s]+)|\[\s*(?:(["'])((?:(?!\2).)*)\2|(\d+))\s*\])/y
  let at = 0
  while (at < text.length) {
    token.lastIndex = at
    const match = token.exec(text)
    if (!match || match[0].length === 0) return null
    // After the first part, a plain word needs its dot: a["b"]d is not a path.
    if (match[1] !== undefined && parts.length > 0 && !match[0].trimStart().startsWith('.')) return null
    parts.push(match[1] ?? match[3] ?? match[4])
    at = token.lastIndex
  }
  return parts
}

export function lookupPath(path: string, context: Record<string, unknown>): unknown {
  const segments = splitTemplatePath(path)
  if (!segments || segments.length === 0 || segments.length > 32 || segments.some(isBlockedPathSegment)) return undefined

  let value: unknown = context
  if (segments[0] === 'trigger') {
    value = context.triggerData
    segments.shift()
  } else if (segments[0] === 'vars') {
    // Organization variables: always the real ones, never a step that happens to be called "vars".
    value = context.vars
    segments.shift()
  } else if (segments[0] === 'store') {
    // Runtime indexes are non-enumerable and disappear from JSON checkpoint copies.
    // Rebuild them from durable node outputs before resolving a store reference.
    value = deriveWorkflowStoreContext(context)
    segments.shift()
  } else if (segments[0] === 'nodes') {
    const existing = context.nodes
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      value = existing
    } else {
      const nodes: Record<string, unknown> = Object.create(null) as Record<string, unknown>
      const ids = Array.isArray(context.__laylaflow_node_ids)
        ? context.__laylaflow_node_ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
        : []
      for (const id of ids) {
        const output = context[id]
        if (output && typeof output === 'object' && !Array.isArray(output)) {
          Object.defineProperty(nodes, id, { configurable: true, enumerable: true, writable: true, value: output })
        }
      }
      value = nodes
    }
    segments.shift()
  } else if (segments[0] === 'context') {
    segments.shift()
  }

  for (const segment of segments) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, segment)) return undefined
    value = (value as Record<string, unknown>)[segment]
  }
  return value
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try { return JSON.stringify(value) } catch { return '' }
}

/**
 * One placeholder: a plain path keeps the original lookup; anything else is a safe expression
 * (functions and arithmetic). An expression that fails resolves to nothing, like a missing path.
 */
function resolvePlaceholder(expression: string, context: Record<string, unknown>): unknown {
  if (isPlainPlaceholderPath(expression)) return lookupPath(expression, context)
  try {
    return evaluateWorkflowExpression(expression, path => lookupPath(path, context))
  } catch {
    return undefined
  }
}

/** Resolve {{path.to.value}} and {{function(...)}} placeholders without eval or prototype-chain access. */
export function resolveWorkflowTemplates<T>(value: T, context: Record<string, unknown>, depth = 0): T {
  if (depth > MAX_TEMPLATE_DEPTH) return '' as T
  if (typeof value === 'string') {
    if (value.length > MAX_TEMPLATE_STRING_LENGTH) return '' as T
    const exact = value.match(/^\{\{\s*([^{}]+?)\s*\}\}$/)
    if (exact) return (resolvePlaceholder(exact[1], context) ?? '') as T
    return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, expression: string) => stringifyTemplateValue(resolvePlaceholder(expression, context))) as T
  }
  if (Array.isArray(value)) return value.map(item => resolveWorkflowTemplates(item, context, depth + 1)) as T
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = NEVER_INTERPOLATE_KEYS.test(key) ? item : resolveWorkflowTemplates(item, context, depth + 1)
    }
    return result as T
  }
  return value
}
