// Leaked-password protection (the advisor WARN tail of the org two-factor gap).
//
// New passwords (sign-up, password reset, password change) are checked against
// the Pwned Passwords corpus before they are accepted, using the k-anonymity
// range API: the password is SHA-1 hashed locally and ONLY the first five
// characters of that hash leave this process, as part of a GET URL. The
// password itself — and its full hash — are never sent anywhere. The API
// answers with the hash suffixes of every password sharing that prefix, and
// the match happens entirely on this machine.
//
// Availability rules:
// - The check fails OPEN: if the corpus cannot be reached within the timeout,
//   answers with a non-2xx status, or returns something unparseable, the
//   password is accepted and the failure is logged. A third-party outage must
//   never make signup itself unavailable.
// - `LEAKED_PASSWORD_CHECK=0` turns the whole check off (the test suite does
//   this so no test ever makes a real outbound call); absent means enabled.
// - Login is deliberately NOT checked: the policy only guards NEW passwords,
//   so a person with an old weak password can still sign in and change it.
import crypto from 'node:crypto'
import logger from '@/lib/logger'

export const LEAKED_PASSWORD_CHECK_TIMEOUT_MS = 1_500
const PWNED_RANGE_BASE = 'https://api.pwnedpasswords.com/range/'
/** Any corpus hit counts, even a single appearance. */
const PWNED_MIN_COUNT = 1

export interface LeakedPasswordDeps {
  fetchFn?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

export interface LeakedPasswordResult {
  /** True when the password appears in the corpus and must be rejected. */
  breached: boolean
  /** False when the corpus could not be consulted — the caller fails open. */
  checked: boolean
}

/** The check is on unless it was explicitly switched off (`LEAKED_PASSWORD_CHECK=0`). */
export function leakedPasswordCheckEnabled(): boolean {
  return process.env.LEAKED_PASSWORD_CHECK !== '0'
}

export function sha1HexUpper(value: string): string {
  return crypto.createHash('sha1').update(value, 'utf8').digest('hex').toUpperCase()
}

/** First five hash characters are sent as the range key; the rest stays local for matching. */
export function pwnedRangeParts(password: string): { prefix: string; suffix: string } {
  const hash = sha1HexUpper(password)
  return { prefix: hash.slice(0, 5), suffix: hash.slice(5) }
}

/**
 * Parse a range response: lines of `HASHSUFFIX:COUNT`. Padding rows, empty
 * lines and malformed lines are ignored; the suffix comparison is
 * case-insensitive so a future lowercase API variant still matches. Returns
 * the hit count, or null when the suffix is not in the response.
 */
export function parsePwnedRangeResponse(body: string, suffix: string): number | null {
  const wanted = suffix.toUpperCase()
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const sep = trimmed.indexOf(':')
    if (sep <= 0) continue
    const candidate = trimmed.slice(0, sep)
    if (candidate.toUpperCase() !== wanted) continue
    const count = Number(trimmed.slice(sep + 1))
    if (!Number.isSafeInteger(count) || count < 0) continue
    return count
  }
  return null
}

/**
 * Consult the Pwned Passwords corpus. Never throws: transport errors, bad
 * statuses and unparseable bodies become `{ breached: false, checked: false }`
 * with a logged warning that carries no password material.
 */
export async function checkPasswordNotBreached(password: string, deps: LeakedPasswordDeps = {}): Promise<LeakedPasswordResult> {
  const { prefix, suffix } = pwnedRangeParts(password)
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  try {
    const response = await fetchFn(`${PWNED_RANGE_BASE}${prefix}`, {
      method: 'GET',
      headers: { 'add-padding': 'true', 'user-agent': 'LaylaFlow (leaked-password-check)' },
      signal: AbortSignal.timeout(LEAKED_PASSWORD_CHECK_TIMEOUT_MS),
    })
    if (!response.ok) {
      logger.warn({ status: response.status, prefixLength: 5 }, 'Leaked-password corpus returned a non-OK status; password accepted unchecked')
      return { breached: false, checked: false }
    }
    const body = await response.text()
    const count = parsePwnedRangeResponse(body, suffix)
    if (count === null) return { breached: false, checked: true }
    if (count >= PWNED_MIN_COUNT) return { breached: true, checked: true }
    return { breached: false, checked: true }
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Leaked-password corpus could not be reached; password accepted unchecked')
    return { breached: false, checked: false }
  }
}

const BREACH_MESSAGE = 'That password has appeared in known data breaches and cannot be used. Please choose a different password.'

/**
 * The one entry point the password routes call. Returns the user-facing
 * rejection message when the password is breached, null when it is fine (or
 * when the corpus could not be consulted, or when the check is disabled).
 */
export async function passwordBreachMessage(password: string, deps: LeakedPasswordDeps = {}): Promise<string | null> {
  if (!leakedPasswordCheckEnabled()) return null
  const result = await checkPasswordNotBreached(password, deps)
  return result.breached ? BREACH_MESSAGE : null
}
