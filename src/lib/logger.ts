import pino from 'pino'
import { currentTraceId } from '@/lib/request-trace'
import { redactSecrets } from '@/lib/redaction'

/**
 * Production structured logger.
 * - JSON output in production, pretty-printed in development
 * - Includes trace/correlation IDs from request headers
 * - Masks credential-like fields without destroying ordinary log context
 */

const SENSITIVE_KEY_PATTERN = /password|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?token|refresh[_-]?token|credential|authorization|cookie|session|set-cookie/i

// Log viewers that show only the message line hide the structured fields, so a failure logged as
// ({ error }, 'X failed') reads as just "X failed". Put the error's own code and message in the line.
export function errorSuffix(first: unknown): string {
  if (!first || typeof first !== 'object') return ''
  const rec = first as Record<string, unknown>
  const err = (rec.error ?? rec.err) as unknown
  if (!err || typeof err !== 'object') return ''
  const e = err as { message?: unknown; code?: unknown }
  const parts = [e.code, e.message].filter((v): v is string => typeof v === 'string' && v.length > 0)
  if (parts.length === 0) return ''
  return ` (${redactSecrets(redactUrlCredentials(parts.join(': ').replace(/\s+/g, ' '))).slice(0, 300)})`
}

export function maskSensitive(obj: unknown, depth = 0): unknown {
  if (depth > 10) return '[max depth reached]'
  if (obj === null || obj === undefined) return obj
  if (obj instanceof Error) return safeError(obj, depth + 1)
  if (typeof obj === 'string') return redactSecrets(redactUrlCredentials(obj))
  if (typeof obj !== 'object') return obj
  if (Array.isArray(obj)) return obj.map(item => maskSensitive(item, depth + 1))

  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = value === null || value === undefined ? value : '[REDACTED]'
    } else {
      result[key] = maskSensitive(value, depth + 1)
    }
  }
  return result
}

// The pretty printer is a dev-only package. A bundled or minimal production image does not ship it, and
// asking pino for a missing transport crashes the process at start-up, so fall back to plain JSON.
const prettyAvailable = (() => {
  try { require.resolve('pino-pretty'); return true } catch { return false }
})()

/** Hide the password in any scheme://user:password@host text (Redis, Postgres, https...). */
export function redactUrlCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:)[^\s]*@/gi, '$1***@')
}

function safeError(error: unknown, depth = 0): unknown {
  if (depth > 10) return '[max depth reached]'
  const serialized = pino.stdSerializers.err(error as Error) as unknown as Record<string, unknown>
  return maskSensitive(serialized, depth + 1)
}

const logger = pino({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  ...(process.env.NODE_ENV !== 'production' && prettyAvailable
    ? {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
            ignore: 'pid,hostname',
          },
        },
      }
    : {}),
  // Every line written while a request runs carries its trace id, so one search returns the whole request.
  mixin() {
    const traceId = currentTraceId()
    return traceId ? { traceId } : {}
  },
  formatters: { level: label => ({ level: label }) },
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: { err: safeError, error: safeError },
  hooks: {
    logMethod(inputArgs, method, _level) {
      if (inputArgs.length >= 1 && typeof inputArgs[0] === 'object' && inputArgs[0] !== null) {
        const suffix = typeof inputArgs[1] === 'string' ? errorSuffix(inputArgs[0]) : ''
        if (suffix) (inputArgs as unknown[])[1] = `${inputArgs[1]}${suffix}`
        if (typeof inputArgs[1] === 'string') (inputArgs as unknown[])[1] = redactSecrets(redactUrlCredentials(inputArgs[1]))
        inputArgs[0] = maskSensitive(inputArgs[0])
      }
      return method.apply(this, inputArgs)
    },
  },
  base: {
    service: 'laylaflow',
    version: process.env.npm_package_version || '1.0.0',
  },
})

export default logger

export function requestLogger(req: Request, ctx?: { userId?: string; orgId?: string }) {
  const traceId = req.headers.get('x-trace-id') || req.headers.get('x-request-id') || crypto.randomUUID()
  return logger.child({
    traceId,
    userId: ctx?.userId,
    orgId: ctx?.orgId,
    method: req.method,
    path: new URL(req.url).pathname,
  })
}
