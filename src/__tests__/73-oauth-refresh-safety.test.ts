import { describe, expect, it } from 'bun:test'
import { ensureValidToken, getOAuthProvider } from '@/services/connectors/oauth-providers'

describe('OAuth refresh safety', () => {
  it('blocks an expired credential when no refresh token is available', async () => {
    const provider = getOAuthProvider('gmail')
    expect(provider).toBeDefined()
    await expect(ensureValidToken(provider!, 'expired-access-token', null, Date.now() - 60_000))
      .rejects.toThrow('cannot be refreshed')
  })

  it('blocks a credential with no known expiry when no refresh token is available', async () => {
    const provider = getOAuthProvider('gmail')
    expect(provider).toBeDefined()
    await expect(ensureValidToken(provider!, 'unknown-expiry-token', null, null))
      .rejects.toThrow('cannot be refreshed')
  })

  it('keeps a valid access token without making a refresh request', async () => {
    const provider = getOAuthProvider('gmail')
    expect(provider).toBeDefined()
    const result = await ensureValidToken(provider!, 'valid-access-token', null, Date.now() + 60 * 60 * 1000)
    expect(result.accessToken).toBe('valid-access-token')
    expect(result.refreshToken).toBeNull()
    expect(result.expiresIn).toBeGreaterThan(0)
  })

  it('surfaces provider invalid_grant responses as a typed reauthorization failure', async () => {
    const configuredProvider = getOAuthProvider('gmail')
    expect(configuredProvider).toBeDefined()
    const provider = { ...configuredProvider!, config: { ...configuredProvider!.config, clientId: 'test-client-id', clientSecret: 'test-client-secret' } }
    let requestedUrl = ''
    await expect(ensureValidToken(provider, 'expired-access-token', 'revoked-refresh-token', Date.now() - 60_000, async (url) => {
      requestedUrl = String(url)
      return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been revoked' }), { status: 400, headers: { 'Content-Type': 'application/json' } })
    })).rejects.toMatchObject({ name: 'OAuthProviderError', providerCode: 'invalid_grant', status: 400 })
    expect(requestedUrl).toBe('https://oauth2.googleapis.com/token')
  })

  it('requests only Gmail send and read scopes rather than full mailbox access', () => {
    const provider = getOAuthProvider('gmail')
    expect(provider?.config.scopes).toContain('https://www.googleapis.com/auth/gmail.send')
    expect(provider?.config.scopes).toContain('https://www.googleapis.com/auth/gmail.readonly')
    expect(provider?.config.scopes).not.toContain('https://mail.google.com/')
  })
})
