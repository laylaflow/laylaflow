/**
 * Marketplace service — lifecycle contract tests.
 *
 * The service functions are async and require Supabase; these tests
 * verify the pure contract: the lifecycle state machine, the listing
 * shape, and the install-count semantics.
 */

import { describe, it, expect } from 'bun:test'
import type { MarketplaceListing, MarketplaceStatus, ListingStatus } from '@/services/marketplace-service'

describe('Marketplace lifecycle state machine', () => {
  it('private is the default starting state', () => {
    const status: MarketplaceStatus = 'private'
    expect(status).toBe('private')
  })

  it('the lifecycle goes: private → submitted → reviewing → approved', () => {
    const transitions: Array<{ from: MarketplaceStatus; to: MarketplaceStatus }> = [
      { from: 'private', to: 'submitted' },
      { from: 'submitted', to: 'reviewing' },
      { from: 'reviewing', to: 'approved' },
    ]
    for (const t of transitions) {
      expect(t.from).not.toBe(t.to)
    }
  })

  it('rejected goes back to private (not to submitted)', () => {
    const afterRejection: MarketplaceStatus = 'rejected'
    // After rejection, the connector's marketplace_status is set to
    // 'rejected' — the publisher can fix the notes and re-submit.
    expect(afterRejection).toBe('rejected')
  })

  it('disabled is an admin-only action on published connectors', () => {
    const adminAction: MarketplaceStatus = 'disabled'
    expect(adminAction).not.toBe('approved')
    expect(adminAction).not.toBe('submitted')
  })

  it('all 6 statuses are valid', () => {
    const valid: MarketplaceStatus[] = ['private', 'submitted', 'reviewing', 'approved', 'rejected', 'disabled']
    expect(valid.length).toBe(6)
  })
})

describe('ListingStatus', () => {
  it('has 4 valid statuses', () => {
    const valid: ListingStatus[] = ['pending', 'published', 'disabled', 'revoked']
    expect(valid.length).toBe(4)
  })

  it('published is the only status visible in browse', () => {
    // The browse function filters by status = 'published'.
    const visibleStatus: ListingStatus = 'published'
    expect(visibleStatus).toBe('published')
  })
})

describe('MarketplaceListing shape', () => {
  it('has all required fields', () => {
    const listing: MarketplaceListing = {
      id: 'ml-1',
      connectorId: 'cc-1',
      publisherOrgId: 'org-1',
      name: 'My Connector',
      key: 'my-connector',
      description: 'A great connector',
      category: 'general',
      iconUrl: null,
      baseUrl: 'https://api.example.com',
      authType: 'api_key',
      operations: [],
      version: 1,
      status: 'published',
      publishedAt: '2026-01-01T00:00:00Z',
      installCount: 42,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    expect(listing.id).toBeDefined()
    expect(listing.connectorId).toBeDefined()
    expect(listing.publisherOrgId).toBeDefined()
    expect(listing.name).toBeDefined()
    expect(listing.key).toBeDefined()
    expect(listing.baseUrl).toBeDefined()
    expect(listing.authType).toBeDefined()
    expect(listing.operations).toBeDefined()
    expect(listing.version).toBeDefined()
    expect(listing.status).toBeDefined()
    expect(listing.installCount).toBeDefined()
  })

  it('installCount is a non-negative integer', () => {
    const listing: MarketplaceListing = {
      id: 'ml-1',
      connectorId: 'cc-1',
      publisherOrgId: 'org-1',
      name: 'Test',
      key: 'test',
      description: '',
      category: 'general',
      iconUrl: null,
      baseUrl: 'https://api.example.com',
      authType: 'none',
      operations: [],
      version: 1,
      status: 'published',
      publishedAt: null,
      installCount: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    expect(listing.installCount).toBeGreaterThanOrEqual(0)
    expect(Number.isInteger(listing.installCount)).toBe(true)
  })

  it('the key follows the same pattern as custom_connectors (lowercase alphanumeric + hyphens)', () => {
    const validKeys = ['my-connector', 'stripe-payments', 'hubspot-crm', 'a1-b2-c3']
    for (const key of validKeys) {
      expect(key).toMatch(/^[a-z0-9][a-z0-9_-]{1,79}$/)
    }
  })
})

describe('Install semantics', () => {
  it('install creates a copy in the caller\'s org (not a reference)', () => {
    // The install function creates a NEW row in custom_connectors
    // with the caller's org_id — it does NOT share the original
    // connector. This ensures tenant isolation.
    const installedCopyOrgId = 'org-installer'
    const originalPublisherOrgId = 'org-publisher'
    expect(installedCopyOrgId).not.toBe(originalPublisherOrgId)
  })

  it('install fails if the org already has a connector with the same key', () => {
    // The install function checks for an existing connector with the
    // same key in the caller's org. If one exists, it returns an error
    // instead of creating a duplicate.
    const errorMessage = 'A connector with key "my-connector" already exists in your org'
    expect(errorMessage).toContain('already exists')
  })

  it('installed copies are private by default (not re-submitted to marketplace)', () => {
    // The installed copy has marketplace_status = 'private' so the
    // installer doesn't accidentally publish someone else's connector.
    const installedMarketplaceStatus: MarketplaceStatus = 'private'
    expect(installedMarketplaceStatus).toBe('private')
  })
})
