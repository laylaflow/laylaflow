/**
 * Sanitise free-text search input before it is interpolated into a PostgREST
 * `.or()` filter string. Inside `.or()` the commas, parentheses, quotes and
 * backslashes are filter syntax, so a raw value such as
 * `x%,metadata.not.is.null` would add conditions of the caller's choosing.
 * Also drops the LIKE wildcards so a term cannot turn into a pattern scan.
 * Returns '' when nothing searchable remains; callers skip the filter then.
 *
 * Keeps `.`, `@`, `+` and `-` so email/phone search still works (contacts). The marketplace uses the
 * stricter allowlist `sanitizeMarketplaceSearchTerm` (services/marketplace-trust.ts) for its own
 * identifier-style search; both strip every character that is filter syntax.
 */
export const SEARCH_TERM_MAX_LENGTH = 100

export function sanitizeSearchTerm(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[,()"'\\%_*:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SEARCH_TERM_MAX_LENGTH)
}

/** Parse a non-negative integer query parameter, clamped to [min, max], with a fallback. */
export function boundedInt(raw: string | null | undefined, fallback: number, min: number, max: number): number {
  if (raw === null || raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n)) return fallback
  return Math.min(Math.max(n, min), max)
}
