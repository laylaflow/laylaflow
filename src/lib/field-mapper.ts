const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])

function parsePath(path: string): string[] {
  const normalized = path.replace(/\[(?:"([^"]+)"|'([^']+)'|(\d+))\]/g, (_match, doubleQuoted, singleQuoted, index) => `.${doubleQuoted ?? singleQuoted ?? index}`)
  const segments = normalized.split('.').filter(Boolean)
  if (!segments.length || segments.some(segment => FORBIDDEN_PATH_SEGMENTS.has(segment))) {
    throw new Error(`Unsafe or empty field path: ${path}`)
  }
  return segments
}

export function readMappedValue(source: unknown, path: string): unknown {
  // Preserve legacy mappings where a top-level key itself contains dots.
  if (source && typeof source === 'object' && Object.prototype.hasOwnProperty.call(source, path)) {
    return (source as Record<string, unknown>)[path]
  }
  return parsePath(path).reduce<unknown>((value, segment) => {
    if (value === null || value === undefined || typeof value !== 'object') return undefined
    if (!Object.prototype.hasOwnProperty.call(value, segment)) return undefined
    return (value as Record<string, unknown>)[segment]
  }, source)
}

function writeMappedValue(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = parsePath(path)
  let cursor = target
  for (const segment of segments.slice(0, -1)) {
    const current = cursor[segment]
    if (current === undefined) cursor[segment] = {}
    else if (!current || typeof current !== 'object' || Array.isArray(current)) {
      throw new Error(`Mapping target conflicts with an existing value: ${path}`)
    }
    cursor = cursor[segment] as Record<string, unknown>
  }
  const leaf = segments[segments.length - 1]
  if (Object.prototype.hasOwnProperty.call(cursor, leaf)) throw new Error(`Duplicate mapping target: ${path}`)
  cursor[leaf] = value
}

export function applyFieldMapping(source: unknown, mapping: Record<string, unknown>): Record<string, unknown> {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('Mapping must be a JSON object')
  const result: Record<string, unknown> = {}
  for (const [targetPath, sourceSpec] of Object.entries(mapping)) {
    const value = typeof sourceSpec === 'string' ? readMappedValue(source, sourceSpec) : sourceSpec
    writeMappedValue(result, targetPath, value)
  }
  return result
}
