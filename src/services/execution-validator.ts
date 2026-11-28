/**
 * Execution Context Validator.
 *
 * Sanitizes user-controlled workflow data and enforces a global serialized
 * payload limit plus depth/key limits. The size budget is calculated once at
 * the root to avoid both under-counting nested payloads and double-counting
 * every serialized subtree during recursion.
 */

const MAX_DEPTH = 10
const MAX_SIZE_BYTES = 512_000
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export interface ValidationError {
  path: string
  message: string
}

export function validateExecutionContext(
  ctx: Record<string, unknown>,
  label = 'context',
): { sanitized: Record<string, unknown>; errors: ValidationError[] } {
  const errors: ValidationError[] = []
  try {
    const serialized = JSON.stringify(ctx)
    const bytes = Buffer.byteLength(serialized, 'utf8')
    if (bytes > MAX_SIZE_BYTES) {
      return {
        sanitized: {},
        errors: [{ path: label, message: `Context exceeds the ${MAX_SIZE_BYTES} byte limit` }],
      }
    }
  } catch {
    return {
      sanitized: {},
      errors: [{ path: label, message: 'Context is not JSON-serializable' }],
    }
  }

  const sanitized = sanitizeValue(ctx, [], MAX_DEPTH, errors, label)
  return {
    sanitized: sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
      ? sanitized as Record<string, unknown>
      : {},
    errors,
  }
}

/**
 * Validate trigger data specifically (the user-controlled input to a workflow).
 */
export function validateTriggerData(
  data: unknown,
): { sanitized: Record<string, unknown>; errors: ValidationError[] } {
  if (data === null || data === undefined || typeof data !== 'object' || Array.isArray(data)) {
    return { sanitized: {}, errors: [{ path: '', message: 'triggerData must be a plain object' }] }
  }
  return validateExecutionContext(data as Record<string, unknown>, 'triggerData')
}

function sanitizeValue(
  value: unknown,
  path: string[],
  remainingDepth: number,
  errors: ValidationError[],
  rootLabel: string,
): unknown {
  if (remainingDepth <= 0) {
    errors.push({ path: path.join('.') || rootLabel, message: `Max depth (${MAX_DEPTH}) exceeded` })
    return undefined
  }

  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'bigint' || typeof value === 'symbol' || typeof value === 'function' || value === undefined) {
    errors.push({ path: path.join('.') || rootLabel, message: `Unsupported or undefined type` })
    return undefined
  }

  if (Array.isArray(value)) {
    if (value.length > 1000) {
      errors.push({ path: path.join('.') || rootLabel, message: `Array too long (${value.length}, max 1000)` })
      return []
    }
    return value.map((item, i) => sanitizeValue(item, [...path, String(i)], remainingDepth - 1, errors, rootLabel))
  }

  const obj = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(obj)) {
    if (BLOCKED_KEYS.has(key)) {
      errors.push({ path: [...path, key].join('.'), message: `Blocked key: ${key}` })
      continue
    }
    result[key] = sanitizeValue(obj[key], [...path, key], remainingDepth - 1, errors, rootLabel)
  }
  return result
}
