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


/** Replace credential-shaped text with [REDACTED]. Does not truncate. */
export function redactSecrets(text: string): string {
  let safe = text
  safe = safe.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
  safe = safe.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]')
  safe = safe.replace(/([?&](?:api[_-]?key|token|secret|password|signature|code|access_token|refresh_token)=)[^&\s]+/gi, '$1[REDACTED]')
  safe = safe.replace(/(["']?(?:authorization|api[_-]?key|token|secret|password|client[_-]?secret|access[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*["']?)[^"',;\s}\]]+/gi, '$1[REDACTED]')
  safe = safe.replace(/(\b(?:authorization|api[_-]?key|token|secret|password|client_secret)\b\s*[:=]\s*)[^,;\s]+/gi, '$1[REDACTED]')
  // Provider-issued credentials that appear without any label.
  safe = safe.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
  safe = safe.replace(/\bya29\.[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
  safe = safe.replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{16,}/g, '[REDACTED]')
  safe = safe.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, '[REDACTED]')
  safe = safe.replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED]')
  safe = safe.replace(/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED]')
  safe = safe.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]')
  return safe
}

export function sanitizeErrorMessage(message: unknown, maxLength = 1000): string {
  return redactSecrets(String(message ?? 'Operation failed').slice(0, maxLength))
}
