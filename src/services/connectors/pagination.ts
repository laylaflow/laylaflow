/**
 * Bounded pagination inputs for connector list operations.
 *
 * Every list operation takes a caller-supplied size (and sometimes a page
 * number). Passing those raw to the provider meant out-of-range values
 * reached the wire: providers reject them confusingly (GitHub caps per_page
 * at 100, Notion page_size at 100, Slack limit at 200, Gmail maxResults at
 * 500), some silently reinterpret them, and nonsense values (negative,
 * float, huge, junk strings) produced failures far from the cause.
 *
 * These pure helpers clamp every size to the provider's documented bounds,
 * using the operation's existing default as the fallback for junk input, so
 * the existing single-page contract (an operation returns one page plus the
 * provider's next cursor where it has one; the workflow decides whether to
 * follow it) carries guaranteed-valid requests. Bounded by construction —
 * no helper loops, ever.
 */

export interface PageSizeBounds {
  /** The operation's existing default, used for absent or non-numeric input. */
  fallback: number
  /** The provider's documented maximum page size. */
  max: number
}

function toFiniteNumber(value: unknown): number | null {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

/** Clamp a caller-supplied page size into [1, bounds.max]; junk falls back to bounds.fallback. */
export function clampPageSize(value: unknown, bounds: PageSizeBounds): number {
  const parsed = toFiniteNumber(value)
  if (parsed === null) return bounds.fallback
  return Math.min(Math.max(Math.trunc(parsed), 1), bounds.max)
}

/** A page number: an integer >= 1; junk, zero and negatives fall back to 1. */
export function clampPage(value: unknown): number {
  const parsed = toFiniteNumber(value)
  if (parsed === null || parsed < 1) return 1
  return Math.trunc(parsed)
}

/**
 * A total-records cap (Airtable maxRecords style): an integer in
 * [1, 10_000], bounded well above any single useful read so a workflow can
 * never ask a provider for an unbounded dump.
 */
export function clampMaxRecords(value: unknown): number {
  const parsed = toFiniteNumber(value)
  if (parsed === null) return 1
  return Math.min(Math.max(Math.trunc(parsed), 1), 10_000)
}
