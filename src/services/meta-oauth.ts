import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import type { OAuthProviderConfig } from '@/services/connectors/types'
import { readBoundedJson } from '@/services/http-utils'

/**
 * Facebook sign-in for Pages, Instagram and Lead Ads.
 *
 * A Facebook user signs in once; the platform then lists the Pages that user manages and saves one
 * connection per Page, holding that Page's own access token. A step therefore picks its account
 * simply by picking a connection. Page tokens obtained from a long-lived user token do not expire,
 * so these connections are marked `never_expires` and are not refreshed; they are invalidated when
 * the user removes the app or changes their password, and then need reconnecting.
 */

export const GRAPH_VERSION = 'v25.0'
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const MAX_PAGES = 200
const MAX_PAGE_REQUESTS = 5

export const META_OAUTH_KEYS = ['facebook_pages', 'instagram', 'facebook_lead_ads', 'facebook_messenger'] as const
export type MetaOAuthKey = typeof META_OAUTH_KEYS[number]

export function isMetaOAuthKey(key: string): key is MetaOAuthKey {
  return (META_OAUTH_KEYS as readonly string[]).includes(key)
}

export const META_SCOPES: Record<MetaOAuthKey, string[]> = {
  facebook_pages: ['pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'pages_manage_posts', 'pages_manage_engagement', 'pages_manage_metadata'],
  instagram: ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish', 'instagram_manage_comments', 'instagram_manage_messages', 'instagram_manage_insights'],
  facebook_lead_ads: ['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_manage_ads', 'leads_retrieval'],
  facebook_messenger: ['pages_show_list', 'pages_read_engagement', 'pages_messaging'],
}

const NAMES: Record<MetaOAuthKey, string> = {
  facebook_pages: 'Facebook Pages',
  instagram: 'Instagram',
  facebook_lead_ads: 'Facebook Lead Ads',
  facebook_messenger: 'Facebook Messenger',
}

export function metaOAuthProviders(env: (key: string) => string): Record<string, OAuthProviderConfig> {
  const providers: Record<string, OAuthProviderConfig> = {}
  for (const key of META_OAUTH_KEYS) {
    providers[key] = {
      key,
      name: NAMES[key],
      config: {
        authorizeUrl: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`,
        tokenUrl: `${GRAPH}/oauth/access_token`,
        clientId: env('META_APP_ID'),
        clientSecret: env('META_APP_SECRET'),
        scopes: META_SCOPES[key],
        scopeSeparator: ',',
      },
    }
  }
  return providers
}

export class MetaOAuthError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: 'META_REQUEST_FAILED' | 'META_NO_PAGES' | 'META_BAD_RESPONSE') {
    super(message)
    this.name = 'MetaOAuthError'
  }
}

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

function graphMessage(body: Record<string, unknown>, status: number): string {
  const error = body.error
  const message = error && typeof error === 'object' ? (error as Record<string, unknown>).message : null
  return typeof message === 'string' && message ? message.slice(0, 300) : `Facebook returned status ${status}`
}

/** Swap the short-lived token from sign-in for a long-lived token and retain its expiry. */
export async function exchangeForLongLivedTokenWithExpiry(
  provider: OAuthProviderConfig,
  shortLivedToken: string,
  fetcher: Fetcher = fetchWithoutRedirects,
): Promise<{ accessToken: string; expiresIn: number | null }> {
  const response = await fetcher(`${GRAPH}/oauth/access_token`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: provider.config.clientId,
      client_secret: provider.config.clientSecret,
      fb_exchange_token: shortLivedToken,
    }).toString(),
    signal: AbortSignal.timeout(30_000),
  })
  const body = await readBoundedJson<Record<string, unknown>>(response).catch(() => ({} as Record<string, unknown>))
  if (!response.ok) throw new MetaOAuthError(graphMessage(body, response.status), response.status, 'META_REQUEST_FAILED')
  if (typeof body.access_token !== 'string' || !body.access_token) {
    throw new MetaOAuthError('Facebook returned an invalid long-lived token', response.status, 'META_BAD_RESPONSE')
  }
  const expiresInRaw = typeof body.expires_in === 'number' ? body.expires_in : Number(body.expires_in)
  const expiresIn = Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? expiresInRaw : null
  return { accessToken: body.access_token, expiresIn }
}

export async function exchangeForLongLivedToken(
  provider: OAuthProviderConfig,
  shortLivedToken: string,
  fetcher: Fetcher = fetchWithoutRedirects,
): Promise<string> {
  const result = await exchangeForLongLivedTokenWithExpiry(provider, shortLivedToken, fetcher)
  return result.accessToken
}

export interface MetaPage {
  id: string
  name: string
  accessToken: string
  instagramAccountId: string | null
  instagramUsername: string | null
}

const GRAPH_ID = /^[0-9]{1,30}$/

/** The Pages the signed-in user manages, each with its own Page access token. */
export async function fetchMetaPages(userToken: string, fetcher: Fetcher = fetchWithoutRedirects): Promise<MetaPage[]> {
  const pages: MetaPage[] = []
  let url: string | null = `${GRAPH}/me/accounts?${new URLSearchParams({
    fields: 'id,name,access_token,instagram_business_account{id,username}',
    limit: '100',
  }).toString()}`
  for (let request = 0; url && request < MAX_PAGE_REQUESTS && pages.length < MAX_PAGES; request += 1) {
    const response: Response = await fetcher(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${userToken}` },
      signal: AbortSignal.timeout(30_000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response).catch(() => ({} as Record<string, unknown>))
    if (!response.ok) throw new MetaOAuthError(graphMessage(body, response.status), response.status, 'META_REQUEST_FAILED')
    if (!Array.isArray(body.data)) throw new MetaOAuthError('Facebook returned an unexpected Pages list', response.status, 'META_BAD_RESPONSE')
    for (const raw of body.data as Array<Record<string, unknown>>) {
      if (typeof raw?.id !== 'string' || !GRAPH_ID.test(raw.id) || typeof raw.access_token !== 'string' || !raw.access_token) continue
      const ig = raw.instagram_business_account as Record<string, unknown> | undefined
      pages.push({
        id: raw.id,
        name: typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 120) : `Page ${raw.id}`,
        accessToken: raw.access_token,
        instagramAccountId: typeof ig?.id === 'string' && GRAPH_ID.test(ig.id) ? ig.id : null,
        instagramUsername: typeof ig?.username === 'string' ? ig.username.slice(0, 80) : null,
      })
      if (pages.length >= MAX_PAGES) break
    }
    const next = (body.paging as Record<string, unknown> | undefined)?.next
    // Only follow a next link that stays on Graph; a Page token must never be sent anywhere else.
    url = typeof next === 'string' && next.startsWith('https://graph.facebook.com/') ? next : null
  }
  return pages
}

/** Pages worth saving for this app: Instagram needs a linked professional account. */
export function pagesForIntegration(key: MetaOAuthKey, pages: MetaPage[]): MetaPage[] {
  return key === 'instagram' ? pages.filter(page => page.instagramAccountId) : pages
}

/** What is stored (encrypted) for one connected Page. */
export function pageCredentialData(key: MetaOAuthKey, page: MetaPage, scopes: string | null, expiresAt: number | null = null): Record<string, unknown> {
  return {
    access_token: page.accessToken,
    refresh_token: null,
    expires_at: expiresAt,
    never_expires: expiresAt === null,
    scopes: scopes ?? META_SCOPES[key].join(','),
    page_id: page.id,
    page_name: page.name,
    ...(key === 'instagram' ? { instagram_account_id: page.instagramAccountId, instagram_username: page.instagramUsername } : {}),
  }
}

export function pageConnectionName(key: MetaOAuthKey, page: MetaPage): string {
  return key === 'instagram' && page.instagramUsername
    ? `Instagram: @${page.instagramUsername}`
    : `${NAMES[key]}: ${page.name}`
}

/**
 * Ask Facebook to send this Page's new-lead notifications to the app's webhook. Needs the Page
 * token's `pages_manage_metadata` permission. Returns null on success or a short reason.
 */
export async function subscribePageToLeadgen(page: MetaPage, fetcher: Fetcher = fetchWithoutRedirects): Promise<string | null> {
  try {
    const response = await fetcher(`${GRAPH}/${encodeURIComponent(page.id)}/subscribed_apps`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${page.accessToken}` },
      body: new URLSearchParams({ subscribed_fields: 'leadgen' }).toString(),
      signal: AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response).catch(() => ({} as Record<string, unknown>))
    if (!response.ok) return graphMessage(body, response.status)
    return body.success === true ? null : 'Facebook did not confirm the subscription'
  } catch (error) {
    return error instanceof Error ? error.message.slice(0, 200) : 'Subscription request failed'
  }
}

/**
 * Meta answers a revoked, expired or de-authorised token with HTTP 400 (OAuthException, code 190 or 102) or 401,
 * with a message like "Error validating access token: Session has expired". This recognises those so the connection
 * can be marked for reconnecting instead of failing the same way on every run.
 */
export function isMetaTokenRevoked(status: number | null | undefined, message: unknown, providerCode?: unknown): boolean {
  if (providerCode === 190 || providerCode === 102 || providerCode === '190' || providerCode === '102') return true
  if (status === 401) return true
  if (typeof message !== 'string') return false
  return /error validating access token|access token (?:has )?(?:expired|is invalid|was invalidated)|session (?:has )?(?:expired|is invalid)|has not authori[sz]ed application|user (?:has )?(?:changed|logged out)|token.*(?:revoked|invalidated)/i.test(message)
}

export const META_RECONNECT_MESSAGE = 'Facebook says this connection was removed or has expired. Open Connections and press Reconnect.'
