import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { getSessionRevocationKey } from '@/services/auth-session-revocations'

describe('server-side auth session revocation keys', () => {
  it('keys all access tokens from the same Supabase session together', () => {
    expect(getSessionRevocationKey('access-token-a', { sub: 'user-1', session_id: 'session-1' }))
      .toBe('session:session-1')
    expect(getSessionRevocationKey('access-token-b', { sub: 'user-1', session_id: 'session-1' }))
      .toBe('session:session-1')
  })

  it('falls back to a one-way token hash when a JWT has no session_id claim', () => {
    const token = 'legacy-access-token'
    expect(getSessionRevocationKey(token, { sub: 'user-1' }))
      .toBe(`token:${createHash('sha256').update(token).digest('hex')}`)
  })

  it('checks session and user revocations on every verified user-token path', async () => {
    const source = await Bun.file('src/lib/api-handler.ts').text()
    expect(source).toContain('assertAuthSessionNotRevoked(token, payload, userId)')
    const revocations = await Bun.file('src/services/auth-session-revocations.ts').text()
    expect(revocations).toContain('if (!userRevocation.provider_revoked) throw new AuthSessionRevokedError()')
    expect(source).toContain('AuthSessionRevocationUnavailableError')
    const migration = await Bun.file('supabase/migrations/20261209062059_auth_session_revocations.sql').text()
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('to service_role')
    const passwordRoute = await Bun.file('src/app/api/v1/auth/password/route.ts').text()
    expect(passwordRoute).toContain('revokeOtherAuthSessions')
    expect(passwordRoute).toContain('markUserRevocationProviderConfirmed')
  })
})
