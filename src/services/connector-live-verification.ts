/**
 * Which apps have been checked against the real provider.
 *
 * An app in the catalogue is built from the provider's documentation and exercised by tests against recorded
 * responses. That shows the code follows the documented contract. It does not show the real service accepts
 * what we send, so the product must never present an app as working until someone has run it for real.
 *
 * To record a verification, add an entry below in the same commit as the evidence. Only after a real call to
 * the provider with a real account:
 *   - `verifiedOn`  the date of the run (YYYY-MM-DD)
 *   - `operations`  the operation keys that were actually executed and returned the expected result
 *   - `evidence`    where the run is written down (for example a section of docs/LIVE_TRIAL.md), never a claim
 *
 * Entries are validated at lookup and by test 386: an entry with a bad date, no evidence, no operations, or
 * naming an app or operation that does not exist is ignored (the app stays "not verified").
 */
export interface LiveVerification {
  verifiedOn: string
  operations: string[]
  evidence: string
}

export const LIVE_VERIFIED: Readonly<Record<string, LiveVerification>> = {}

export function isValidVerification(entry: LiveVerification | undefined): entry is LiveVerification {
  return Boolean(
    entry
    && /^\d{4}-\d{2}-\d{2}$/.test(entry.verifiedOn)
    && !Number.isNaN(Date.parse(entry.verifiedOn))
    && Array.isArray(entry.operations) && entry.operations.length > 0
    && entry.evidence.trim().length > 0,
  )
}

export function liveVerificationFor(key: string, registry: Readonly<Record<string, LiveVerification>> = LIVE_VERIFIED): LiveVerification | null {
  const entry = Object.prototype.hasOwnProperty.call(registry, key) ? registry[key] : undefined
  return isValidVerification(entry) ? entry : null
}

export function isLiveVerified(key: string, registry: Readonly<Record<string, LiveVerification>> = LIVE_VERIFIED): boolean {
  return liveVerificationFor(key, registry) !== null
}
