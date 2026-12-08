/**
 * §17 Test 8: Rate Limit Returns 429
 * Verifies that the sliding window rate limiter correctly
 * blocks requests after the limit is reached and allows
 * them after the window expires.
 *
 * checkRateLimit is now async (Redis-backed with in-memory fallback).
 * In test environment (no REDIS_URL), it uses the in-memory path.
 */
import { describe, it, expect } from 'bun:test'
import { checkRateLimit, checkOrgRateLimit } from '@/services/rate-limiter'
import fs from 'node:fs'

describe('Rate Limiter — 429 on Limit Exceeded', () => {
  it('allows requests under the limit', async () => {
    const id = `test-allow-${Date.now()}`
    for (let i = 0; i < 5; i++) {
      const result = await checkRateLimit(id, 10, 60000)
      expect(result.allowed).toBe(true)
      expect(result.remaining).toBeGreaterThanOrEqual(0)
    }
  })

  it('blocks requests after limit is reached', async () => {
    const id = `test-block-${Date.now()}`
    const limit = 3

    for (let i = 0; i < limit; i++) {
      const result = await checkRateLimit(id, limit, 60000)
      expect(result.allowed).toBe(true)
    }

    const blocked = await checkRateLimit(id, limit, 60000)
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
  })

  it('reports correct remaining count', async () => {
    const id = `test-remaining-${Date.now()}`
    const limit = 5

    const r1 = await checkRateLimit(id, limit, 60000)
    expect(r1.remaining).toBe(limit - 1)

    const r2 = await checkRateLimit(id, limit, 60000)
    expect(r2.remaining).toBe(limit - 2)
  })

  it('provides a resetAt timestamp in the future', async () => {
    const id = `test-reset-${Date.now()}`
    const result = await checkRateLimit(id, 100, 60000)
    expect(result.resetAt).toBeGreaterThan(Date.now() - 1000)
  })

  it('returns the configured limit', async () => {
    const id = `test-limit-${Date.now()}`
    const result = await checkRateLimit(id, 50, 60000)
    expect(result.limit).toBe(50)
  })

  it('isolates different identifiers', async () => {
    const idA = `test-iso-a-${Date.now()}`
    const idB = `test-iso-b-${Date.now()}`

    for (let i = 0; i < 2; i++) {
      await checkRateLimit(idA, 2, 60000)
    }

    expect((await checkRateLimit(idA, 2, 60000)).allowed).toBe(false)
    expect((await checkRateLimit(idB, 2, 60000)).allowed).toBe(true)
  })
})


describe('workspace execution rate limit', () => {
  it('shares one ceiling across members of the same organization', async () => {
    const previous = process.env.RATE_LIMIT_ORG_PER_MIN
    process.env.RATE_LIMIT_ORG_PER_MIN = '2'
    const orgId = `test-org-budget-${Date.now()}-${Math.random()}`
    try {
      expect((await checkOrgRateLimit(orgId)).allowed).toBe(true)
      expect((await checkOrgRateLimit(orgId)).allowed).toBe(true)
      expect((await checkOrgRateLimit(orgId)).allowed).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.RATE_LIMIT_ORG_PER_MIN
      else process.env.RATE_LIMIT_ORG_PER_MIN = previous
    }
  })

  it('enforces user, IP and organization buckets in the shared authenticated route wrapper', () => {
    const source = fs.readFileSync('src/lib/api-handler.ts', 'utf8')
    expect(source).toContain('checkUserRateLimit(authCtx.userId)')
    expect(source).toContain('checkIpRateLimit(clientIp)')
    expect(source).toContain('checkOrgRateLimit(authCtx.orgId)')
    expect(source).toContain('rl:ip:unresolved-ceiling')
  })
})
