import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { checkPublicHandoffIpRateLimit, checkPublicHandoffTokenRateLimit } from '@/services/rate-limiter'

describe('public hand-off rate limiting and request bounds', () => {
  test('enforces independent source and bearer-token ceilings', async () => {
    const previousIp = process.env.PUBLIC_HANDOFF_IP_PER_MIN
    const previousToken = process.env.PUBLIC_HANDOFF_TOKEN_PER_MIN
    process.env.PUBLIC_HANDOFF_IP_PER_MIN = '2'
    process.env.PUBLIC_HANDOFF_TOKEN_PER_MIN = '2'
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`
    const token = `apr-${randomUUID()}`
    try {
      expect((await checkPublicHandoffIpRateLimit(ip)).allowed).toBe(true)
      expect((await checkPublicHandoffIpRateLimit(ip)).allowed).toBe(true)
      expect((await checkPublicHandoffIpRateLimit(ip)).allowed).toBe(false)
      expect((await checkPublicHandoffTokenRateLimit(token)).allowed).toBe(true)
      expect((await checkPublicHandoffTokenRateLimit(token)).allowed).toBe(true)
      expect((await checkPublicHandoffTokenRateLimit(token)).allowed).toBe(false)
    } finally {
      if (previousIp === undefined) delete process.env.PUBLIC_HANDOFF_IP_PER_MIN
      else process.env.PUBLIC_HANDOFF_IP_PER_MIN = previousIp
      if (previousToken === undefined) delete process.env.PUBLIC_HANDOFF_TOKEN_PER_MIN
      else process.env.PUBLIC_HANDOFF_TOKEN_PER_MIN = previousToken
    }
  })

  test('public hand-off and authenticated approval routes cap raw JSON before parsing', () => {
    const handoff = readFileSync('src/app/api/handoff/[token]/route.ts', 'utf8')
    const approval = readFileSync('src/app/api/v1/approvals/[id]/route.ts', 'utf8')
    expect(handoff).toContain('readBoundedRequestJson<Record<string, unknown>>(request, 16 * 1024)')
    expect(handoff).not.toContain('request.json()')
    expect(handoff).toContain('checkPublicHandoffIpRateLimit')
    expect(handoff).toContain('checkPublicHandoffTokenRateLimit')
    expect(approval).toContain('readBoundedRequestJson<Record<string, unknown>>(req, 16 * 1024)')
  })
})
