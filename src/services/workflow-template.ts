const MAX_TEMPLATE_DEPTH = 20
const MAX_TEMPLATE_STRING_LENGTH = 200_000
const BLOCKED_PATH_SEGMENT = /(?:^__proto__$|^constructor$|^prototype$|secret|password|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|credential)/i
const NEVER_INTERPOLATE_KEYS = /^(?:credentialId|credential_id|apiKey|api_key|access_token|refresh_token|authorization|base_url|pinned)$/i

function lookupPath(path: string, context: Record<string, unknown>): unknown {
  const segments = path.trim().split('.').filter(Boolean)
  if (segments.length === 0 || segments.length > 32 || segments.some(segment => BLOCKED_PATH_SEGMENT.test(segment))) return undefined

  let value: unknown = context
  if (segments[0] === 'trigger') {
    value = context.triggerData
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

/** Resolve {{path.to.value}} placeholders without eval or prototype-chain access. */
export function resolveWorkflowTemplates<T>(value: T, context: Record<string, unknown>, depth = 0): T {
  if (depth > MAX_TEMPLATE_DEPTH) return '' as T
  if (typeof value === 'string') {
    if (value.length > MAX_TEMPLATE_STRING_LENGTH) return '' as T
    const exact = value.match(/^\{\{\s*([^{}]+?)\s*\}\}$/)
    if (exact) return (lookupPath(exact[1], context) ?? '') as T
    return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, path: string) => stringifyTemplateValue(lookupPath(path, context))) as T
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
