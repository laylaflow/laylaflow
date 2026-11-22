import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { decryptCredentialAsync, encryptCredential } from '@/services/credential-vault'
import { verifyWebhookSignature } from '@/services/billing-paystack'
import { hashEmailForLog } from '@/lib/email-log-hash'

const KEY = 'a'.repeat(64)
const saved = { ...process.env }
beforeEach(() => { process.env.CREDENTIAL_ENCRYPTION_KEY = KEY })
afterEach(() => { process.env = { ...saved } })
const src = (p: string) => readFileSync(p, 'utf8')

describe('credential vault envelope validation', () => {
  test('round-trips', async () => {
    expect(await decryptCredentialAsync(encryptCredential({ a: 1 }))).toEqual({ a: 1 })
  })
  test('a truncated auth tag is rejected', async () => {
    const [v, id, iv, tag, ct] = encryptCredential({ a: 1 }).split(':')
    await expect(decryptCredentialAsync([v, id, iv, tag.slice(0, 8), ct].join(':'))).rejects.toThrow()
  })
  test('a key with non-hex characters of the right length is rejected', () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'z'.repeat(64)
    expect(() => encryptCredential({ a: 1 })).toThrow(/32-byte hex/)
  })
})

describe('paystack webhook signature', () => {
  test('returns false (does not throw) when the secret key is not configured', () => {
    delete process.env.PAYSTACK_SECRET_KEY
    expect(verifyWebhookSignature('{}', 'abc')).toBe(false)
  })
})

describe('erasure log email', () => {
  test('is a normalised hash, never the address', () => {
    const h = hashEmailForLog(' Alice@Example.com ')
    expect(h).toBe(hashEmailForLog('alice@example.com'))
    expect(h).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(h).not.toContain('alice')
    expect(hashEmailForLog(undefined)).toBe('')
  })
  test('the audit-log fallback in the erase route never carries the plaintext address either', () => {
    const r = src('src/app/api/v1/profile/erase/route.ts')
    expect(r).not.toMatch(/user_email: userEmail/)
    expect(r).not.toMatch(/userId: ctx\.userId, userEmail/)
  })
  test('routes use it', () => {
    expect(src('src/app/api/v1/profile/erase/route.ts')).toContain('hashEmailForLog(userEmail)')
    expect(src('src/app/api/v1/profile/export/route.ts')).toContain('hashEmailForLog(')
  })
})

describe('session and route hardening (source contracts)', () => {
  test('password change signs out other sessions', () => {
    expect(src('src/app/api/v1/auth/password/route.ts')).toContain("signOut(token, 'others')")
  })
  test('erase clears the refresh cookie', () => {
    expect(src('src/app/api/v1/profile/erase/route.ts')).toContain('clearRefreshCookie(response)')
  })
  test('mfa route is rate limited and reads factors fresh', () => {
    const r = src('src/app/api/v1/profile/mfa/route.ts')
    expect(r).toContain('rl:mfa:${ctx.userId}')
    expect(r).toContain('{ fresh: true }')
  })
  test('comment edit/delete is limited to the author or an org admin', () => {
    const r = src('src/app/api/v1/workflows/[id]/comments/[commentId]/route.ts')
    expect(r).toContain('Only the author or an organization admin can edit this comment')
    expect(r).toContain('Only the author or an organization admin can delete this comment')
  })
  test('every Caddy body limit, including the commented domain block, is 4MB', () => {
    expect(src('Caddyfile')).not.toContain('max_size 2MB')
  })
  test('git-sync scopes the existing-workflow lookup in the query', () => {
    expect(src('src/services/git-sync.ts')).toContain(".in('project_id', projectIdsList)")
  })
  test('oauth callback never builds a relative redirect', () => {
    const r = src('src/app/api/v1/oauth/callback/route.ts')
    expect(r).not.toContain("NEXT_PUBLIC_APP_URL || ''")
    expect(r).toContain('requestUrl.origin')
  })
  test('Caddy body limit covers the 4 MiB route limit; Dockerfile does not curl|bash', () => {
    expect(src('Caddyfile')).toContain('max_size 4MB')
    expect(src('Dockerfile')).not.toMatch(/curl[^\n]*\|\s*bash/)
  })
})
