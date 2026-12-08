// Pure helpers for the event trigger framework: interval clamping, backoff,
// payload truncation and last-error sanitization. No I/O — everything here is
// unit-testable without network or database.

/** Node data default; the database column and zod-free sync validation share these bounds. */
export const EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS = 300
export const EVENT_TRIGGER_INTERVAL_MIN_SECONDS = 60
export const EVENT_TRIGGER_INTERVAL_MAX_SECONDS = 3600

/** Bounded batch: at most this many events leave one poll per trigger. */
export const EVENT_TRIGGER_MAX_EVENTS_PER_POLL = 25

/** Payloads larger than this are truncated before becoming triggerData (64 KB). */
export const EVENT_TRIGGER_MAX_PAYLOAD_BYTES = 64 * 1024

/** Pollers get exactly this long per provider call. */
export const EVENT_TRIGGER_POLL_TIMEOUT_MS = 20_000

/** A trigger that fails this many times in a row is disabled. */
export const EVENT_TRIGGER_MAX_CONSECUTIVE_FAILURES = 10

/** last_error is plain short text; anything longer is cut. */
export const EVENT_TRIGGER_MAX_LAST_ERROR_LENGTH = 500

/**
 * Clamp a caller-supplied poll interval. Junk, out-of-range or non-integer
 * values fall back to the default; everything is bounded to [60, 3600].
 */
export function clampPollIntervalSeconds(value: unknown): number {
  const n = Number(value)
  if (!Number.isSafeInteger(n)) return EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS
  if (n < EVENT_TRIGGER_INTERVAL_MIN_SECONDS) return EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS
  if (n > EVENT_TRIGGER_INTERVAL_MAX_SECONDS) return EVENT_TRIGGER_INTERVAL_MAX_SECONDS
  return n
}

/**
 * Exponential backoff for a failed poll: base interval doubling per
 * consecutive failure, hard-capped at one hour. failureNumber is 1 for the
 * first failure.
 */
export function backoffDelaySeconds(pollIntervalSeconds: number, failureNumber: number): number {
  const safeInterval = clampPollIntervalSeconds(pollIntervalSeconds)
  const safeFailure = Math.max(1, Math.floor(failureNumber))
  const backoff = safeInterval * Math.pow(2, safeFailure)
  return Math.min(backoff, EVENT_TRIGGER_INTERVAL_MAX_SECONDS)
}

/**
 * Truncate an event payload so it never exceeds maxBytes once serialized as
 * triggerData. Long string fields are cut with a visible marker; if cutting
 * strings is not enough (many small fields), rounds tighten the per-string
 * cap. The final fallback keeps a truthful stub instead of failing the poll —
 * the event id and a marker survive, the bulk does not.
 */
export function truncateEventPayload(
  payload: Record<string, unknown>,
  maxBytes: number = EVENT_TRIGGER_MAX_PAYLOAD_BYTES,
): Record<string, unknown> {
  const byteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
  if (byteLength(payload) <= maxBytes) return payload

  const cutStrings = (value: unknown, cap: number, depth: number): unknown => {
    if (typeof value === 'string') {
      return value.length > cap ? value.slice(0, Math.max(0, cap - 1)) + '…' : value
    }
    if (Array.isArray(value)) return value.slice(0, cap === 0 ? 0 : value.length).map(item => cutStrings(item, cap, depth + 1))
    if (value && typeof value === 'object' && depth < 8) {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = cutStrings(item, cap, depth + 1)
      return out
    }
    return Array.isArray(value) ? [] : value
  }

  let cap = 4096
  for (let round = 0; round < 12; round++) {
    const candidate = cutStrings(payload, cap, 0) as Record<string, unknown>
    if (byteLength(candidate) <= maxBytes) return candidate
    cap = Math.floor(cap / 2)
  }
  return { truncated: true, note: 'Event payload exceeded the size limit and was dropped; see provider documentation.' }
}

const SECRET_PATTERNS: RegExp[] = [
  /bearer\s+[A-Za-z0-9\-._~+/=]{8,}/gi,
  /authorization\s*[:=]\s*\S+/gi,
  /(access[_-]?token|api[_-]?key|refresh[_-]?token|client[_-]?secret|password)\s*[:=]\s*\S+/gi,
]

/**
 * last_error is stored in plain text and surfaced through the read-only API.
 * Strip anything that smells like a credential, collapse whitespace, cut to
 * the column bound. Errors must never carry secrets.
 */
export function sanitizeLastError(message: string): string {
  let text = String(message ?? '').replace(/\s+/g, ' ').trim()
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]')
  return text.slice(0, EVENT_TRIGGER_MAX_LAST_ERROR_LENGTH)
}

/**
 * The dedupe key startExecution enforces: unique per trigger per event.
 * Bounded to startExecution's own contract (≤200 chars, no line breaks).
 */
export function eventTriggerIdempotencyKey(triggerId: string, eventId: string): string {
  const key = `event:${triggerId}:${eventId}`
  if (key.length > 200 || /[\r\n]/.test(key)) {
    throw new Error(`Event id is not usable in an idempotency key (length ${key.length})`)
  }
  return key
}

/**
 * An id must be a short, line-break-free, non-empty string: it feeds the
 * idempotency key and the cursor id sets. Anything else fails the poll
 * loudly instead of being silently dropped.
 */
export function isUsableEventId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= 180 && !/[\r\n]/.test(id)
}
