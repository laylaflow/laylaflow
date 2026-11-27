import { describe, expect, it } from 'bun:test'
import {
  exchangeForLongLivedToken, exchangeForLongLivedTokenWithExpiry, fetchMetaPages, metaOAuthProviders, pageConnectionName, pageCredentialData,
  pagesForIntegration, MetaOAuthError, META_OAUTH_KEYS,
} from '@/services/meta-oauth'
import { buildAuthorizationUrl, getOAuthProvider } from '@/services/connectors/oauth-providers'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const provider = metaOAuthProviders(key => (key === 'META_APP_ID' ? 'app-1' : key === 'META_APP_SECRET' ? 'secret-1' : ''))

describe('Facebook sign-in for Pages, Instagram and Lead Ads', () => {
  it('registers all three apps with the app credentials from the server environment', () => {
    expect(Object.keys(provider)).toEqual([...META_OAUTH_KEYS])
    expect(provider.facebook_pages.config.clientId).toBe('app-1')
    expect(getOAuthProvider('facebook_lead_ads')).toBeDefined()
  })

  it('builds a Facebook dialog URL with comma-separated scopes and the right permissions per app', () => {
    const url = new URL(buildAuthorizationUrl(provider.facebook_lead_ads, 'state-1', 'https://app.example/cb'))
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v25.0/dialog/oauth')
    expect(url.searchParams.get('scope')).toBe('pages_show_list,pages_read_engagement,pages_manage_metadata,pages_manage_ads,leads_retrieval')
    expect(url.searchParams.get('state')).toBe('state-1')
    expect(provider.facebook_pages.config.scopes).toContain('pages_manage_posts')
    expect(provider.instagram.config.scopes).toContain('instagram_content_publish')
  })

  it('exchanges for a long-lived token without putting the secret in the URL', async () => {
    let url = ''; let body = ''
    const token = await exchangeForLongLivedToken(provider.facebook_pages, 'short', async (input, init) => {
      url = String(input); body = String(init?.body); return json({ access_token: 'long' })
    })
    expect(token).toBe('long')
    expect(url).not.toContain('secret-1')
    expect(body).toContain('grant_type=fb_exchange_token')
    expect(body).toContain('fb_exchange_token=short')
  })

  it('retains the long-lived Meta token expiry for token health alerts', async () => {
    const result = await exchangeForLongLivedTokenWithExpiry(provider.facebook_pages, 'short', async () => json({ access_token: 'long', expires_in: 5_184_000 }))
    expect(result).toEqual({ accessToken: 'long', expiresIn: 5_184_000 })
  })

  it('reports Facebook errors as typed errors and never echoes tokens', async () => {
    const failure = exchangeForLongLivedToken(provider.facebook_pages, 'short-secret-token', async () => json({ error: { message: 'Invalid OAuth access token.' } }, 400))
    await expect(failure).rejects.toBeInstanceOf(MetaOAuthError)
    await expect(failure).rejects.toMatchObject({ status: 400, code: 'META_REQUEST_FAILED' })
    await expect(failure).rejects.not.toThrow('short-secret-token')
  })

  it('lists managed Pages with a Bearer header, skips malformed rows and follows Graph pagination only', async () => {
    const calls: Array<{ url: string; auth: string | null }> = []
    const pages = await fetchMetaPages('user-token', async (input, init) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') })
      if (calls.length === 1) {
        return json({
          data: [
            { id: '111', name: 'Shop', access_token: 'page-a', instagram_business_account: { id: '999', username: 'shop' } },
            { id: 'not-numeric', name: 'Bad', access_token: 'x' },
            { id: '222', name: 'No token' },
          ],
          paging: { next: 'https://graph.facebook.com/v25.0/me/accounts?after=abc' },
        })
      }
      return json({ data: [{ id: '333', name: 'Second', access_token: 'page-b' }], paging: { next: 'https://evil.example/steal' } })
    })
    expect(pages.map(page => page.id)).toEqual(['111', '333'])
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.auth === 'Bearer user-token')).toBe(true)
    expect(calls[0].url).not.toContain('user-token')
    expect(pages[0]).toMatchObject({ instagramAccountId: '999', instagramUsername: 'shop' })
  })

  it('rejects an unexpected Pages response instead of saving nothing silently', async () => {
    await expect(fetchMetaPages('t', async () => json({ nope: true }))).rejects.toMatchObject({ code: 'META_BAD_RESPONSE' })
  })

  it('saves Instagram only for Pages with a linked professional account', () => {
    const pages = [
      { id: '1', name: 'A', accessToken: 'a', instagramAccountId: '9', instagramUsername: 'a_ig' },
      { id: '2', name: 'B', accessToken: 'b', instagramAccountId: null, instagramUsername: null },
    ]
    expect(pagesForIntegration('instagram', pages).map(page => page.id)).toEqual(['1'])
    expect(pagesForIntegration('facebook_pages', pages)).toHaveLength(2)
  })

  it('stores a 60-day expiry when Meta returns an expiring long-lived token', () => {
    const page = { id: '1', name: 'Shop', accessToken: 'tok', instagramAccountId: '9', instagramUsername: 'shop_ig' }
    const expiresAt = Date.now() + 5_184_000 * 1000
    expect(pageCredentialData('facebook_pages', page, null, expiresAt)).toMatchObject({ expires_at: expiresAt, never_expires: false })
  })

  it('stores a never-expiring Page connection that matches what the connectors read', () => {
    const page = { id: '1', name: 'Shop', accessToken: 'tok', instagramAccountId: '9', instagramUsername: 'shop_ig' }
    expect(pageCredentialData('facebook_pages', page, null)).toMatchObject({ access_token: 'tok', page_id: '1', never_expires: true })
    expect(pageCredentialData('instagram', page, 'a,b')).toMatchObject({ instagram_account_id: '9', scopes: 'a,b' })
    expect(pageConnectionName('instagram', page)).toBe('Instagram: @shop_ig')
    expect(pageConnectionName('facebook_lead_ads', page)).toBe('Facebook Lead Ads: Shop')
  })
})
