const SENSITIVE_KEY = /(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|cookie|set-cookie|session|private[_-]?key)/i

/** Remove secrets from data that can safely be shown in execution history/debug output. */
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[MAX_DEPTH]'
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, depth + 1))
  if (!value || typeof value !== 'object') return value

  const output: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : redactSensitive(item, depth + 1)
  }
  return output
}


export function sanitizeErrorMessage(message: unknown, maxLength = 1000): string {
  let safe = String(message ?? 'Operation failed').slice(0, maxLength)
  safe = safe.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
  safe = safe.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]')
  safe = safe.replace(/([?&](?:api[_-]?key|token|secret|password|signature|code|access_token|refresh_token)=)[^&\s]+/gi, '$1[REDACTED]')
  safe = safe.replace(/(\b(?:api[_-]?key|token|secret|password|client_secret)\b\s*[:=]\s*)[^,;\s]+/gi, '$1[REDACTED]')
  return safe
}
