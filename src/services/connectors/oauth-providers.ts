import { fetchWithoutRedirects } from './http-client'
import type { OAuthProviderConfig } from './types'
import { metaOAuthProviders } from '@/services/meta-oauth'

import { readBoundedJson } from '@/services/http-utils'

export class OAuthProviderError extends Error {
  constructor(message: string, public readonly providerCode: string | null, public readonly status: number) {
    super(message)
    this.name = 'OAuthProviderError'
  }
}

type OAuthFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
/**
 * OAuth provider configurations for all integrations that support OAuth2.
 * Client IDs and secrets are read from environment variables at runtime,
 * so the app owner configures them in .env — NOT the end user.
 *
 */

function env(key: string): string {
  const v = process.env[key]
  if (!v) return ''
  return v
}

export function getOAuthProviders(): Record<string, OAuthProviderConfig> {
  return {
    ...metaOAuthProviders(env),
    slack: {
      key: 'slack',
      name: 'Slack',
      config: {
        authorizeUrl: 'https://slack.com/oauth/v2/authorize',
        tokenUrl: 'https://slack.com/api/oauth.v2.access',
        clientId: env('SLACK_CLIENT_ID'),
        clientSecret: env('SLACK_CLIENT_SECRET'),
        scopes: ['chat:write', 'chat:write.public', 'channels:read', 'channels:history', 'users:read'],
        extraParams: { user_scope: 'search:read' },
      },
    },
    gmail: {
      key: 'gmail',
      name: 'Gmail',
      config: {
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        clientId: env('GOOGLE_CLIENT_ID'),
        clientSecret: env('GOOGLE_CLIENT_SECRET'),
        scopes: ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/userinfo.email'],
        extraParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    google_sheets: {
      key: 'google_sheets',
      name: 'Google Sheets',
      config: {
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        clientId: env('GOOGLE_CLIENT_ID'),
        clientSecret: env('GOOGLE_CLIENT_SECRET'),
        scopes: ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.readonly'],
        extraParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    google_forms: {
      key: 'google_forms',
      name: 'Google Forms',
      config: {
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        clientId: env('GOOGLE_CLIENT_ID'),
        clientSecret: env('GOOGLE_CLIENT_SECRET'),
        scopes: ['https://www.googleapis.com/auth/forms.body.readonly', 'https://www.googleapis.com/auth/forms.responses.readonly', 'https://www.googleapis.com/auth/drive.metadata.readonly'],
        extraParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    google_calendar: {
      key: 'google_calendar',
      name: 'Google Calendar',
      config: {
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        clientId: env('GOOGLE_CLIENT_ID'),
        clientSecret: env('GOOGLE_CLIENT_SECRET'),
        scopes: ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy', 'https://www.googleapis.com/auth/userinfo.email'],
        extraParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    hubspot: {
      key: 'hubspot',
      name: 'HubSpot',
      config: {
        authorizeUrl: 'https://app.hubspot.com/oauth/authorize',
        tokenUrl: 'https://api.hubapi.com/oauth/v1/token',
        clientId: env('HUBSPOT_CLIENT_ID'),
        clientSecret: env('HUBSPOT_CLIENT_SECRET'),
        scopes: ['crm.objects.contacts.read', 'crm.objects.contacts.write', 'crm.objects.deals.read', 'crm.objects.deals.write'],
      },
    },
    notion: {
      key: 'notion',
      name: 'Notion',
      config: {
        authorizeUrl: 'https://api.notion.com/v1/oauth/authorize',
        tokenUrl: 'https://api.notion.com/v1/oauth/token',
        clientId: env('NOTION_CLIENT_ID'),
        clientSecret: env('NOTION_CLIENT_SECRET'),
        scopes: [],
        extraParams: { owner: 'user' },
        includeScope: false,
      },
      tokenHeaders: { 'Notion-Version': '2026-03-11' },
      clientAuthMethod: 'basic',
      tokenContentType: 'json',
    },
    salesforce: {
      key: 'salesforce',
      name: 'Salesforce',
      config: {
        authorizeUrl: 'https://login.salesforce.com/services/oauth2/authorize',
        tokenUrl: 'https://login.salesforce.com/services/oauth2/token',
        clientId: env('SALESFORCE_CLIENT_ID'),
        clientSecret: env('SALESFORCE_CLIENT_SECRET'),
        scopes: ['api', 'refresh_token', 'web'],
      },
    },
    github: {
      key: 'github',
      name: 'GitHub',
      config: {
        authorizeUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        clientId: env('GITHUB_CLIENT_ID'),
        clientSecret: env('GITHUB_CLIENT_SECRET'),
        scopes: ['repo', 'read:org', 'read:user'],
      },
      tokenHeaders: { Accept: 'application/json' },
    },
    google_drive: {
      key: 'google_drive',
      name: 'Google Drive',
      config: {
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        clientId: env('GOOGLE_CLIENT_ID'),
        clientSecret: env('GOOGLE_CLIENT_SECRET'),
        scopes: ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/userinfo.email'],
        extraParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    intercom: {
      key: 'intercom',
      name: 'Intercom',
      config: {
        authorizeUrl: 'https://app.intercom.com/oauth',
        tokenUrl: 'https://api.intercom.io/auth/eagle/token',
        clientId: env('INTERCOM_CLIENT_ID'),
        clientSecret: env('INTERCOM_CLIENT_SECRET'),
        scopes: [],
      },
    },
    basecamp: {
      key: 'basecamp',
      name: 'Basecamp',
      config: {
        authorizeUrl: 'https://launchpad.37signals.com/authorization/new',
        tokenUrl: 'https://launchpad.37signals.com/authorization/token',
        clientId: env('BASECAMP_CLIENT_ID'),
        clientSecret: env('BASECAMP_CLIENT_SECRET'),
        scopes: [],
      },
      clientAuthMethod: 'basic',
    },
    constant_contact: {
      key: 'constant_contact',
      name: 'Constant Contact',
      config: {
        authorizeUrl: 'https://api.cc.email/v3/idfed',
        tokenUrl: 'https://idfed.cc.auth/oauth2/default/v1/token',
        clientId: env('CONSTANT_CONTACT_CLIENT_ID'),
        clientSecret: env('CONSTANT_CONTACT_CLIENT_SECRET'),
        scopes: ['account_read', 'contact_data', 'campaign_data'],
      },
      clientAuthMethod: 'basic',
    },
    box: {
      key: 'box',
      name: 'Box',
      config: {
        authorizeUrl: 'https://account.box.com/api/oauth2/authorize',
        tokenUrl: 'https://api.box.com/oauth2/token',
        clientId: env('BOX_CLIENT_ID'),
        clientSecret: env('BOX_CLIENT_SECRET'),
        scopes: [],
        extraParams: { response_type: 'code' },
      },
    },
    monday: {
      key: 'monday',
      name: 'Monday.com',
      config: {
        authorizeUrl: 'https://auth.monday.com/oauth2/authorize',
        tokenUrl: 'https://auth.monday.com/oauth2/token',
        clientId: env('MONDAY_CLIENT_ID'),
        clientSecret: env('MONDAY_CLIENT_SECRET'),
        scopes: [],
      },
      clientAuthMethod: 'basic',
    },
    square: {
      key: 'square',
      name: 'Square',
      config: {
        authorizeUrl: 'https://connect.squareup.com/oauth2/authorize',
        tokenUrl: 'https://connect.squareup.com/oauth2/token',
        clientId: env('SQUARE_CLIENT_ID'),
        clientSecret: env('SQUARE_CLIENT_SECRET'),
        scopes: ['PAYMENTS_READ', 'PAYMENTS_WRITE', 'ORDERS_READ', 'ORDERS_WRITE', 'CUSTOMERS_READ', 'CUSTOMERS_WRITE'],
      },
    },
    gusto: {
      key: 'gusto',
      name: 'Gusto',
      config: {
        authorizeUrl: 'https://api.gusto.com/oauth/authorize',
        tokenUrl: 'https://api.gusto.com/oauth/token',
        clientId: env('GUSTO_CLIENT_ID'),
        clientSecret: env('GUSTO_CLIENT_SECRET'),
        scopes: ['employee_data:read', 'employee_data:write', 'payroll:read', 'company:read'],
      },
    },
    lever: {
      key: 'lever',
      name: 'Lever',
      config: {
        authorizeUrl: 'https://api.lever.co/authorize',
        tokenUrl: 'https://api.lever.co/oauth/token',
        clientId: env('LEVER_CLIENT_ID'),
        clientSecret: env('LEVER_CLIENT_SECRET'),
        scopes: ['applications:read:admin', 'candidates:read:admin', 'candidates:write:admin', 'opportunities:read:admin', 'opportunities:write:admin'],
      },
    },
    zoho_crm: {
      key: 'zoho_crm',
      name: 'Zoho CRM',
      config: {
        authorizeUrl: 'https://accounts.zoho.com/oauth/v2/auth',
        tokenUrl: 'https://accounts.zoho.com/oauth/v2/token',
        clientId: env('ZOHO_CLIENT_ID'),
        clientSecret: env('ZOHO_CLIENT_SECRET'),
        scopes: ['ZohoCRM.modules.ALL', 'ZohoCRM.settings.ALL'],
        extraParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    teams: {
      key: 'teams',
      name: 'Microsoft Teams',
      config: {
        authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        clientId: env('TEAMS_CLIENT_ID'),
        clientSecret: env('TEAMS_CLIENT_SECRET'),
        scopes: ['https://graph.microsoft.com/Channel.ReadBasic.All', 'https://graph.microsoft.com/ChannelMessage.Send', 'https://graph.microsoft.com/Team.ReadBasic.All', 'https://graph.microsoft.com/OnlineMeetings.ReadWrite'],
      },
    },
    outlook: {
      key: 'outlook',
      name: 'Microsoft Outlook',
      config: {
        authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        clientId: env('OUTLOOK_CLIENT_ID'),
        clientSecret: env('OUTLOOK_CLIENT_SECRET'),
        scopes: ['https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/Mail.ReadBasic', 'https://graph.microsoft.com/Calendars.ReadWrite', 'offline_access'],
      },
    },
  }
}

export function getOAuthProvider(key: string): OAuthProviderConfig | undefined {
  return getOAuthProviders()[key]
}

/**
 * Build the OAuth authorization URL.
 * The user is redirected here to approve the connection.
 */
export function buildAuthorizationUrl(
  provider: OAuthProviderConfig,
  state: string,
  redirectUri: string,
): string {
  const params = new URLSearchParams({
    client_id: provider.config.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state,
    ...(provider.config.includeScope === false ? {} : { scope: provider.config.scopes.join(provider.config.scopeSeparator ?? ' ') }),
    ...provider.config.extraParams,
  })
  return `${provider.config.authorizeUrl}?${params.toString()}`
}

/**
 * Exchange an authorization code for tokens.
 */
export async function exchangeCodeForTokens(
  provider: OAuthProviderConfig,
  code: string,
  redirectUri: string,
): Promise<{
  accessToken: string
  refreshToken: string | null
  expiresIn: number
  scopes: string | null
  extra: Record<string, unknown>
}> {
  if (!provider.config.clientId || !provider.config.clientSecret) {
    throw new Error(`OAuth provider ${provider.key} is not configured on the server`)
  }

  const params: Record<string, string> = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    ...(provider.clientAuthMethod === 'basic' ? {} : {
      client_id: provider.config.clientId,
      client_secret: provider.config.clientSecret,
    }),
    ...(provider.tokenBodyParams || {}),
  }
  const contentType = provider.tokenContentType || 'form'
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...provider.tokenHeaders,
  }
  if (provider.clientAuthMethod === 'basic') {
    headers.Authorization = `Basic ${Buffer.from(`${provider.config.clientId}:${provider.config.clientSecret}`).toString('base64')}`
  }
  let body: string
  if (contentType === 'json') {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(params)
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(params).toString()
  }

  const response = await fetchWithoutRedirects(provider.config.tokenUrl, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(30000),
  })

  if (!response.ok) {
    await response.text().catch(() => '')
    throw new Error(`OAuth token exchange failed (${response.status})`)
  }

  const data = await readBoundedJson(response) as Record<string, unknown>
  if (typeof data.access_token !== 'string' || data.access_token.length === 0) {
    throw new Error('OAuth token exchange returned an invalid access token')
  }
  if (data.expires_in !== undefined && (!Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0)) {
    throw new Error('OAuth token exchange returned an invalid expiration')
  }

  return {
    accessToken: data.access_token,
    refreshToken: (data.refresh_token as string) || null,
    expiresIn: data.expires_in === undefined ? 3600 : Number(data.expires_in),
    scopes: (data.scope as string) || null,
    extra: extractExtraFields(data),
  }
}

/**
 * Refresh an OAuth access token.
 */
export async function refreshAccessToken(
  provider: OAuthProviderConfig,
  refreshToken: string,
  fetcher: OAuthFetch = fetchWithoutRedirects,
): Promise<{
  accessToken: string
  refreshToken: string | null
  expiresIn: number
}> {
  if (!provider.config.clientId || !provider.config.clientSecret) {
    throw new Error(`OAuth provider ${provider.key} is not configured on the server`)
  }

  const params: Record<string, string> = {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    ...(provider.clientAuthMethod === 'basic' ? {} : {
      client_id: provider.config.clientId,
      client_secret: provider.config.clientSecret,
    }),
    ...(provider.tokenBodyParams || {}),
  }
  const contentType = provider.tokenContentType || 'form'
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...provider.tokenHeaders,
  }
  if (provider.clientAuthMethod === 'basic') {
    headers.Authorization = `Basic ${Buffer.from(`${provider.config.clientId}:${provider.config.clientSecret}`).toString('base64')}`
  }
  let body: string
  if (contentType === 'json') {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(params)
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(params).toString()
  }

  const response = await fetcher(provider.config.tokenUrl, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(30000),
  })

  if (!response.ok) {
    let providerCode: string | null = null
    let description = 'OAuth token refresh failed'
    try {
      const errorData = await readBoundedJson(response) as Record<string, unknown>
      if (typeof errorData.error === 'string') providerCode = errorData.error
      if (typeof errorData.error_description === 'string') description = errorData.error_description
    } catch {
      // Preserve the HTTP status when a provider returns a non-JSON error body.
    }
    throw new OAuthProviderError(`OAuth token refresh failed (${response.status}): ${description}`, providerCode, response.status)
  }

  const data = await readBoundedJson(response) as Record<string, unknown>
  if (typeof data.access_token !== 'string' || data.access_token.length === 0) {
    throw new Error('OAuth token refresh returned an invalid access token')
  }
  if (data.expires_in !== undefined && (!Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0)) {
    throw new Error('OAuth token refresh returned an invalid expiration')
  }
  return {
    accessToken: data.access_token,
    refreshToken: (data.refresh_token as string) || null,
    expiresIn: data.expires_in === undefined ? 3600 : Number(data.expires_in),
  }
}

/**
 * Auto-refresh a token if it's expiring soon.
 * Returns the access token (possibly refreshed).
 */
export async function ensureValidToken(
  provider: OAuthProviderConfig,
  accessToken: string,
  refreshToken: string | null,
  expiresAt: number | null,
  fetcher: OAuthFetch = fetchWithoutRedirects,
): Promise<{ accessToken: string; refreshToken: string | null; expiresIn: number }> {
  const buffer = 300_000 // 5 minutes
  if (expiresAt && Date.now() < expiresAt - buffer) {
    return { accessToken, refreshToken, expiresIn: Math.floor((expiresAt - Date.now()) / 1000) }
  }

  if (!refreshToken) {
    throw new Error('OAuth credential cannot be refreshed without a refresh token')
  }

  const result = await refreshAccessToken(provider, refreshToken, fetcher)
  return {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken || refreshToken,
    expiresIn: result.expiresIn,
  }
}

function extractExtraFields(data: Record<string, unknown>): Record<string, unknown> {
  const standard = new Set(['access_token', 'refresh_token', 'expires_in', 'scope', 'token_type'])
  const extra: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(data)) {
    if (!standard.has(k)) {
      extra[k] = v
    }
  }
  return extra
}
