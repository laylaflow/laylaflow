/**
 * 236 — Marketplace trust module (Track 4) — pure decision tests.
 *
 * The trust rules of the marketplace live in exactly one pure module
 * (marketplace-trust.ts): the platform reviewer resolution, the search
 * sanitizer, the side-effect computation over the Track 3 classifier,
 * and the status-action matrix. Every rule here is a security boundary,
 * so each is pinned without a single outbound call.
 */

import { describe, it, expect, afterEach } from 'bun:test'
import {
  MARKETPLACE_REVIEWER_ENV,
  resolvePlatformReviewer,
  sanitizeMarketplaceSearchTerm,
  classifyListingOperations,
  evaluateListingAction,
  resolveApprovalTrustTier,
  LISTING_STATUS_TRANSITIONS,
  TRUST_TIERS,
} from '@/services/marketplace-trust'

const REVIEWER_ENV_VALUE = process.env[MARKETPLACE_REVIEWER_ENV]

afterEach(() => {
  if (REVIEWER_ENV_VALUE === undefined) {
    delete process.env[MARKETPLACE_REVIEWER_ENV]
  } else {
    process.env[MARKETPLACE_REVIEWER_ENV] = REVIEWER_ENV_VALUE
  }
})

describe('resolvePlatformReviewer — fail-closed', () => {
  it('denies everyone when the allowlist env is unset', () => {
    delete process.env[MARKETPLACE_REVIEWER_ENV]
    const decision = resolvePlatformReviewer('reviewer@example.com')
    expect(decision.isReviewer).toBe(false)
    expect(decision.reason).toContain(MARKETPLACE_REVIEWER_ENV)
  })

  it('denies everyone when the allowlist env is blank', () => {
    process.env[MARKETPLACE_REVIEWER_ENV] = '   '
    const decision = resolvePlatformReviewer('reviewer@example.com')
    expect(decision.isReviewer).toBe(false)
  })

  it('denies a blank or non-string email', () => {
    process.env[MARKETPLACE_REVIEWER_ENV] = 'reviewer@example.com'
    for (const candidate of ['', '   ', undefined, null, 42]) {
      expect(resolvePlatformReviewer(candidate).isReviewer).toBe(false)
    }
  })

  it('accepts an allowlisted email case-insensitively', () => {
    process.env[MARKETPLACE_REVIEWER_ENV] = 'Reviewer@Example.com, other@example.com'
    expect(resolvePlatformReviewer('reviewer@example.com').isReviewer).toBe(true)
    expect(resolvePlatformReviewer('  REVIEWER@example.com  ').isReviewer).toBe(true)
    expect(resolvePlatformReviewer('other@example.com').isReviewer).toBe(true)
  })

  it('rejects a non-allowlisted email while others pass', () => {
    process.env[MARKETPLACE_REVIEWER_ENV] = 'reviewer@example.com'
    expect(resolvePlatformReviewer('attacker@example.com').isReviewer).toBe(false)
    expect(resolvePlatformReviewer('reviewer@example.com.attacker.test').isReviewer).toBe(false)
  })

  it('parses the allowlist on every call — no stale caching', () => {
    process.env[MARKETPLACE_REVIEWER_ENV] = 'reviewer@example.com'
    expect(resolvePlatformReviewer('reviewer@example.com').isReviewer).toBe(true)
    process.env[MARKETPLACE_REVIEWER_ENV] = 'someone-else@example.com'
    expect(resolvePlatformReviewer('reviewer@example.com').isReviewer).toBe(false)
    expect(resolvePlatformReviewer('someone-else@example.com').isReviewer).toBe(true)
  })
})

describe('sanitizeMarketplaceSearchTerm — PostgREST filter injection is impossible', () => {
  it('keeps plain words, digits, spaces, hyphens and underscores', () => {
    expect(sanitizeMarketplaceSearchTerm('crm leads-2026_x')).toBe('crm leads-2026_x')
  })

  it('strips every PostgREST filter-syntax character', () => {
    // Commas separate or-clauses; dots separate column from operator;
    // parens group; percent signs are ilike wildcards; quotes break out.
    const injections = [
      'x,key.eq.locked',
      'x),name.eq.admin,(y',
      '%',
      'x%25',
      'name.eq."published"',
      'a.b.c',
      'x,or(y.eq.z)',
    ]
    for (const payload of injections) {
      const sanitized = sanitizeMarketplaceSearchTerm(payload)
      expect(sanitized).not.toContain(',')
      expect(sanitized).not.toContain('(')
      expect(sanitized).not.toContain(')')
      expect(sanitized).not.toContain('.')
      expect(sanitized).not.toContain('%')
      expect(sanitized).not.toContain('"')
    }
  })

  it('strips control characters and unicode operators', () => {
    expect(sanitizeMarketplaceSearchTerm('a\u0000b')).toBe('ab')
    expect(sanitizeMarketplaceSearchTerm('a$b`c;d')).toBe('abcd')
  })

  it('caps the term at 80 characters', () => {
    expect(sanitizeMarketplaceSearchTerm('a'.repeat(500)).length).toBe(80)
  })

  it('non-string input yields an empty term (no search)', () => {
    for (const candidate of [undefined, null, 123, {}, []]) {
      expect(sanitizeMarketplaceSearchTerm(candidate)).toBe('')
    }
  })
})

describe('classifyListingOperations — the Track 3 classifier applied to listings', () => {
  it('classifies GET operations as reads, non-payment writes as high risk', () => {
    const result = classifyListingOperations({
      baseUrl: 'https://api.example.com',
      operations: [
        { key: 'list_contacts', method: 'GET', path: '/v1/contacts' },
        { key: 'create_contact', method: 'POST', path: '/v1/contacts' },
        { key: 'update_contact', method: 'PUT', path: '/v1/contacts/123' },
      ],
    })
    const reads = result.operations.filter(op => op.effect === 'external_read')
    const writes = result.operations.filter(op => op.effect === 'external_write')
    expect(reads.length).toBe(1)
    expect(writes.length).toBe(2)
    expect(result.totals.reads).toBe(1)
    expect(result.totals.writes).toBe(2)
    expect(result.totals.destructive).toBe(0)
    expect(result.totals.financial).toBe(0)
    expect(result.totals.maxRiskTier).toBe('high')
  })

  it('marks DELETE operations destructive and critical', () => {
    const result = classifyListingOperations({
      baseUrl: 'https://api.example.com',
      operations: [{ key: 'delete_contact', method: 'DELETE', path: '/v1/contacts/123' }],
    })
    expect(result.operations[0].destructive).toBe(true)
    expect(result.operations[0].riskTier).toBe('critical')
    expect(result.totals.destructive).toBe(1)
    expect(result.totals.maxRiskTier).toBe('critical')
  })

  it('marks non-GET operations against payment-API hosts as financial critical', () => {
    const result = classifyListingOperations({
      baseUrl: 'https://api.stripe.com',
      operations: [
        { key: 'create_charge', method: 'POST', path: '/v1/charges' },
        { key: 'get_balance', method: 'GET', path: '/v1/balance' },
      ],
    })
    const post = result.operations.find(op => op.key === 'create_charge')
    const get = result.operations.find(op => op.key === 'get_balance')
    expect(post?.financial).toBe(true)
    expect(post?.riskTier).toBe('critical')
    // Reads against a payment host stay reads — the financial flag is
    // for money-movement (non-GET) calls only.
    expect(get?.financial).toBe(false)
    expect(result.totals.financial).toBe(1)
    expect(result.totals.maxRiskTier).toBe('critical')
  })

  it('treats a malformed operation as an unverified write — never lowers the risk picture', () => {
    const result = classifyListingOperations({
      baseUrl: 'https://api.example.com',
      operations: [{ key: 'list_things', method: 'GET', path: '/things' }, 'not-an-object', null, 42],
    })
    expect(result.operations.length).toBe(4)
    expect(result.totals.writes).toBe(3)
    expect(result.totals.maxRiskTier).toBe('high')
  })

  it('handles a missing operations array without crashing', () => {
    const result = classifyListingOperations({ baseUrl: 'https://api.example.com', operations: [] })
    expect(result.operations.length).toBe(0)
    expect(result.totals.maxRiskTier).toBe('none')
  })
})

describe('evaluateListingAction — kill-switch authorization matrix', () => {
  it('disable and restore are platform-reviewer-only', () => {
    for (const action of ['disable', 'restore'] as const) {
      expect(evaluateListingAction({ action, isPlatformReviewer: false, isPublisherOrgAdmin: true }).allowed).toBe(false)
      expect(evaluateListingAction({ action, isPlatformReviewer: true, isPublisherOrgAdmin: false }).allowed).toBe(true)
    }
  })

  it('revoke is allowed for the platform reviewer OR the publisher org admin', () => {
    expect(evaluateListingAction({ action: 'revoke', isPlatformReviewer: true, isPublisherOrgAdmin: false }).allowed).toBe(true)
    expect(evaluateListingAction({ action: 'revoke', isPlatformReviewer: false, isPublisherOrgAdmin: true }).allowed).toBe(true)
    expect(evaluateListingAction({ action: 'revoke', isPlatformReviewer: false, isPublisherOrgAdmin: false }).allowed).toBe(false)
  })

  it('an org admin can never disable — the platform boundary holds', () => {
    const denial = evaluateListingAction({ action: 'disable', isPlatformReviewer: false, isPublisherOrgAdmin: true })
    expect(denial.allowed).toBe(false)
    if (!denial.allowed) expect(denial.reason).toContain('platform reviewer')
  })

  it('the transition matrix is internally consistent', () => {
    for (const [action, transition] of Object.entries(LISTING_STATUS_TRANSITIONS)) {
      expect(transition.from.length).toBeGreaterThan(0)
      expect(transition.from).not.toContain(transition.to)
      if (action === 'disable') {
        expect(transition.from).toEqual(['published'])
        expect(transition.to).toBe('disabled')
      }
      if (action === 'restore') {
        expect(transition.from).toEqual(['disabled'])
        expect(transition.to).toBe('published')
      }
      if (action === 'revoke') {
        expect(transition.to).toBe('revoked')
      }
    }
  })
})

describe('resolveApprovalTrustTier', () => {
  it('defaults to community when no tier is given', () => {
    for (const candidate of [undefined, null, '']) {
      const decision = resolveApprovalTrustTier(candidate)
      expect('tier' in decision && decision.tier).toBe('community')
    }
  })

  it('accepts exactly the two declared tiers', () => {
    for (const tier of TRUST_TIERS) {
      const decision = resolveApprovalTrustTier(tier)
      expect('tier' in decision && decision.tier).toBe(tier)
    }
    expect(TRUST_TIERS).toEqual(['community', 'verified'])
  })

  it('rejects anything outside the tier list (fail-closed, no coercion)', () => {
    for (const candidate of ['first_party', 'gold', 'admin', true, 1, {}]) {
      const decision = resolveApprovalTrustTier(candidate)
      expect('error' in decision).toBe(true)
    }
  })
})
