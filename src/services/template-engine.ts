// Template engine for variable substitution in workflow definitions

interface TemplateContext {
  [key: string]: unknown
}

/**
 * Replace {{variable}} placeholders in a string with context values.
 * Supports nested paths like {{trigger.body.type}}
 */
export function renderTemplate(template: string, context: TemplateContext): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_match, path: string) => {
    const value = resolvePath(context, path.trim())
    return value !== undefined ? String(value) : ''
  })
}

/**
 * Recursively render all string values in an object
 */
export function renderObject<T>(obj: T, context: TemplateContext): T {
  if (typeof obj === 'string') {
    return renderTemplate(obj, context) as unknown as T
  }
  if (Array.isArray(obj)) {
    return obj.map(item => renderObject(item, context)) as unknown as T
  }
  if (obj !== null && typeof obj === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
      result[key] = renderObject(value, context)
    }
    return result as T
  }
  return obj
}

function resolvePath(obj: unknown, path: string): unknown {
  const parts = path.split('.')
  let current = obj
  for (const part of parts) {
    if (current === null || current === undefined) return undefined
    if (typeof current === 'object' && part in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[part]
    } else {
      return undefined
    }
  }
  return current
}
