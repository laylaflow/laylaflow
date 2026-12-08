/**
 * Marketplace trust module (Track 4) — the pure decision layer for the
 * connector marketplace's trust model.
 *
 * Everything in this file is synchronous and free of I/O: no database,
 * no environment reads except the one documented below, no HTTP. The
 * routes and the marketplace service call these helpers so the trust
 * rules exist in exactly one place and can be pinned by tests
 * (236-marketplace-trust.test.ts) without a single outbound call.
 *
 * Three decisions live here:
 *
 *   1. Who may review marketplace submissions (platform reviewer).
 *      The pre-Track-4 review route gated on the CALLER's own org role
 *      and then approved any connector by id — any org admin could
 *      self-approve their org's submission. That trust boundary is
 *      wrong for a marketplace: the reviewer must be independent of the
 *      publisher. The reviewer set is an explicit ops allowlist
 *      (LAYLAFLOW_MARKETPLACE_REVIEWERS, comma-separated emails,
 *      case-insensitive). Fail-closed: unset or empty means nobody can
 *      review, so a misconfigured environment freezes the marketplace
 *      instead of opening it.
 *
 *   2. What user-controlled text may be interpolated into PostgREST
 *      filters. The browse endpoint passes the caller's `search` term
 *      into `.or("name.ilike.%…,…")`; PostgREST filter syntax uses
 *      commas, parens and dots, so an unescaped term could alter the
 *      filter. The sanitizer keeps only a safe charset.
 *
 *   3. What a listing DOES. Every operation of a submitted connector is
 *      classified through the Track 3 side-effect classifier
 *      (classifyHttpSideEffect) so reviews, browse results and installs
 *      all see the same write/destructive/financial picture — the same
 *      single source of truth the publish gate uses. No second
 *      classifier is written here.
 */

import { classifyHttpSideEffect, type SideEffectRiskTier } from '@/services/workflow-side-effects'

/** Environment variable holding the platform reviewer allowlist. */
export const MARKETPLACE_REVIEWER_ENV = 'LAYLAFLOW_MARKETPLACE_REVIEWERS'

export interface PlatformReviewerDecision {
  isReviewer: boolean
  /** Short reason for logs and denial messages — never includes the allowlist itself. */
  reason: string
}

/**
 * Resolve whether this email belongs to a platform reviewer.
 *
 * Fail-closed by construction: an unset/blank env, a blank email, or a
 * non-exact (case-insensitive) match all resolve to `isReviewer: false`.
 * The env value is parsed on every call (no module-level caching) so an
 * ops rotation takes effect immediately in serverless environments.
 */
export function resolvePlatformReviewer(email: unknown): PlatformReviewerDecision {
  const rawEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!rawEmail) {
    return { isReviewer: false, reason: 'the caller has no verified email' }
  }
  const rawAllowlist = process.env[MARKETPLACE_REVIEWER_ENV]
  if (typeof rawAllowlist !== 'string' || rawAllowlist.trim() === '') {
    return {
      isReviewer: false,
      reason: `no platform reviewers are configured (set ${MARKETPLACE_REVIEWER_ENV})`,
    }
  }
  const reviewers = rawAllowlist
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(entry => entry.length > 0)
  if (reviewers.includes(rawEmail)) {
    return { isReviewer: true, reason: 'caller is on the platform reviewer allowlist' }
  }
  return { isReviewer: false, reason: 'caller is not on the platform reviewer allowlist' }
}

/**
 * Sanitize a caller-supplied marketplace search term before it is
 * interpolated into a PostgREST `or` filter.
 *
 * Keeps letters, digits, spaces, underscores and hyphens; everything
 * else (commas, parens, dots, percent signs, quotes — i.e. every
 * character PostgREST filter syntax or an ilike pattern could abuse) is
 * stripped. The result is capped at 80 characters and trimmed. An empty
 * result means "no search".
 */
export function sanitizeMarketplaceSearchTerm(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .trim()
    .slice(0, 80)
}

// ---------------------------------------------------------------------------
// Listing side-effect computation — the Track 3 classifier applied to a
// custom connector's operations.
// ---------------------------------------------------------------------------

const RISK_ORDER: SideEffectRiskTier[] = ['none', 'low', 'medium', 'high', 'critical']

export interface ClassifiedListingOperation {
  key: string
  method: string
  effect: string
  riskTier: SideEffectRiskTier
  categories: string[]
  financial: boolean
  destructive: boolean
  summary: string
}

export interface ListingSideEffects {
  operations: ClassifiedListingOperation[]
  totals: {
    reads: number
    writes: number
    destructive: number
    financial: number
    maxRiskTier: SideEffectRiskTier
  }
}

/**
 * Classify every operation of a connector manifest through the Track 3
 * side-effect classifier. Custom connector operations carry a
 * schema-validated HTTP method and a path on the connector's base URL,
 * so `classifyHttpSideEffect(method, baseUrl + path)` is authoritative
 * here: GET/HEAD → read, DELETE → destructive critical, any non-GET
 * against a payment-API host → financial critical, everything else →
 * write. Unknown/garbage methods fall into the classifier's
 * conservative POST reading, exactly like http_request nodes.
 *
 * Operations that are not plain objects are counted as unverified
 * writes in the aggregate (the conservative reading) but produce no
 * per-op entry beyond a synthetic one — a malformed manifest should
 * never silently lower the risk picture.
 */
export function classifyListingOperations(params: {
  baseUrl: string
  operations: unknown[]
}): ListingSideEffects {
  const classified: ClassifiedListingOperation[] = []
  const operations = Array.isArray(params.operations) ? params.operations : []

  for (const op of operations) {
    if (!op || typeof op !== 'object' || Array.isArray(op)) {
      classified.push({
        key: '',
        method: 'POST',
        effect: 'external_write',
        riskTier: 'high',
        categories: ['external_http'],
        financial: false,
        destructive: false,
        summary: 'Unverified operation shape — treated as a write',
      })
      continue
    }
    const record = op as Record<string, unknown>
    const method = typeof record.method === 'string' ? record.method : ''
    const path = typeof record.path === 'string' ? record.path : ''
    const key = typeof record.key === 'string' ? record.key : ''
    const base = params.baseUrl || 'https://custom-connector.invalid'
    let url = path
    try {
      url = new URL(path, base).toString()
    } catch {
      // The classifier only needs the hostname; fall back to the base URL.
      url = base
    }
    const result = classifyHttpSideEffect(method, url)
    classified.push({
      key,
      method: method.toUpperCase() || 'POST',
      effect: result.effect,
      riskTier: result.riskTier,
      categories: [...result.categories],
      financial: result.financial,
      destructive: result.destructive,
      summary: result.summary,
    })
  }

  const totals = {
    reads: classified.filter(op => op.effect === 'external_read').length,
    writes: classified.filter(op => op.effect === 'external_write').length,
    destructive: classified.filter(op => op.destructive).length,
    financial: classified.filter(op => op.financial).length,
    maxRiskTier: 'none' as SideEffectRiskTier,
  }
  for (const op of classified) {
    if (RISK_ORDER.indexOf(op.riskTier) > RISK_ORDER.indexOf(totals.maxRiskTier)) {
      totals.maxRiskTier = op.riskTier
    }
  }

  return { operations: classified, totals }
}

// ---------------------------------------------------------------------------
// Listing status actions — the kill-switch / rollback / revoke matrix.
// ---------------------------------------------------------------------------

export type ListingStatusAction = 'disable' | 'restore' | 'revoke'

export const LISTING_STATUS_TRANSITIONS: Record<ListingStatusAction, {
  from: string[]
  to: string
}> = {
  // Platform kill-switch: remove a malicious or broken listing from the
  // catalog AND disable every installed copy that came from it.
  disable: { from: ['published'], to: 'disabled' },
  // Rollback: bring a disabled listing back to the catalog. Installed
  // copies stay disabled — re-enabling them is an explicit per-org act,
  // never an automatic side effect.
  restore: { from: ['disabled'], to: 'published' },
  // Withdrawal: the publisher pulls their connector (or the platform
  // pulls a compromised one). Terminal — the connector must be
  // re-submitted as a new semver to return.
  revoke: { from: ['published', 'disabled'], to: 'revoked' },
}

export interface ListingActionAuthorization {
  action: ListingStatusAction
  isPlatformReviewer: boolean
  /** Caller holds owner/admin in the listing's publisher org (resolved upstream, scoped to that org). */
  isPublisherOrgAdmin: boolean
}

export type ListingActionDecision =
  | { allowed: true }
  | { allowed: false; reason: string }

/**
 * Pure authorization + transition matrix for the status route.
 *
 *   disable / restore — platform reviewer only (org admins have no
 *   global marketplace powers; that was the Track 4 authorization fix).
 *   revoke            — platform reviewer OR the publisher org's
 *   owner/admin withdrawing their own listing.
 *
 * Transition validity is checked separately from identity so a wrong
 * state gets a precise message ("already disabled") instead of a
 * generic denial.
 */
export function evaluateListingAction(params: ListingActionAuthorization): ListingActionDecision {
  const transition = LISTING_STATUS_TRANSITIONS[params.action]
  if (!transition) return { allowed: false, reason: `Unknown listing action ${params.action}` }

  const identityOk = params.isPlatformReviewer
    || (params.action === 'revoke' && params.isPublisherOrgAdmin)
  if (!identityOk) {
    if (params.action === 'revoke') {
      return { allowed: false, reason: 'Only the publisher org owner/admin or a platform reviewer can revoke a listing' }
    }
    return { allowed: false, reason: 'Only a platform reviewer can disable or restore marketplace listings' }
  }
  return { allowed: true }
}

/** All statuses a listing may legally be in (mirrors migration 0140). */
export const LISTING_STATUSES = ['pending', 'published', 'disabled', 'revoked', 'superseded'] as const

/** Trust tiers a reviewer can grant. 'first_party' is reserved and never settable via the API. */
export const TRUST_TIERS = ['community', 'verified'] as const
export type ListingTrustTier = (typeof TRUST_TIERS)[number]

/**
 * Validate a caller-supplied trust tier for an approval. Undefined or
 * empty means 'community'. Anything outside the tier list is rejected
 * (fail-closed) rather than coerced.
 */
export function resolveApprovalTrustTier(raw: unknown): { tier: ListingTrustTier } | { error: string } {
  if (raw === undefined || raw === null || raw === '') return { tier: 'community' }
  if (typeof raw === 'string' && (TRUST_TIERS as readonly string[]).includes(raw)) {
    return { tier: raw as ListingTrustTier }
  }
  return { error: `trustTier must be one of: ${TRUST_TIERS.join(', ')}` }
}
