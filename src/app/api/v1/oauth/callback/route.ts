import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { getOAuthProvider, exchangeCodeForTokens } from '@/services/connectors/oauth-providers'
import { encryptCredential } from '@/services/credential-vault'
import { safeSingle } from '@/lib/safe-single'
import { oauthStateCookieOptions, oauthStateMatchesCookie, OAUTH_STATE_COOKIE } from '@/lib/oauth-state-cookie'

/**
 * GET /api/v1/oauth/callback?code=xxx&state=yyy
 * 
 * OAuth callback endpoint. Exchanges the authorization code for tokens
 * and creates a credential in the database.
 * 
 * Redirects to the frontend credentials page with success/failure status.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const error = url.searchParams.get('error')

  if (error) {
    return redirectWithError(url, 'OAuth authorization failed')
  }

  if (!code || !state) {
    return redirectWithError(url, 'Missing code or state parameter')
  }

  // The approval must come from the browser that started the flow. Checked before the
  // state is consumed so a forged or cross-browser callback cannot burn a valid attempt.
  if (!oauthStateMatchesCookie(request.cookies.get(OAUTH_STATE_COOKIE)?.value, state)) {
    return redirectWithError(url, 'This authorization was not started in this browser. Please start the connection again.')
  }

  // Atomically consume the state. This both enforces expiry and prevents a
  // second callback from replaying the same authorization response.
  const { data: consumedStates, error: stateError } = await supabaseAdmin.rpc('consume_oauth_state', { p_state: state })
  const oauthState = Array.isArray(consumedStates) ? consumedStates[0] : consumedStates
  if (stateError || !oauthState) {
    return redirectWithError(url, 'Invalid or expired OAuth state. Please try again.')
  }

  const integrationKey = String(oauthState.integration_key || '')
  const projectId = String(oauthState.project_id || '')
  const userId = String(oauthState.user_id || '')
  const orgId = String(oauthState.org_id || '')

  // Revalidate the authorization relationship at the sensitive credential
  // persistence boundary. Membership/project access may have changed while
  // the user was on the provider's consent screen.
  const { data: membership } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('user_id')
    .eq('user_id', userId)
    .eq('org_id', orgId)
    .eq('status', 'active')
    .maybeSingle()
  if (!membership) return redirectWithError(url, 'Your organization access is no longer active.')

  const { data: project } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('id', projectId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!project) return redirectWithError(url, 'The selected project is no longer available.')

  const provider = getOAuthProvider(integrationKey)
  if (!provider) {
    return redirectWithError(url, 'OAuth provider is not configured')
  }

  const redirectUri = `${process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || ''}/api/v1/oauth/callback`

  try {
    const tokens = await exchangeCodeForTokens(provider, code, redirectUri)

    // Store the credential
    const credentialData: Record<string, unknown> = {
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expires_at: Date.now() + tokens.expiresIn * 1000,
      scopes: tokens.scopes,
      ...tokens.extra,
    }

    const encrypted = encryptCredential(credentialData)
    // AUDIT-FOLLOWUP fix: same Date.now()-collision issue as
    // credentials/route.ts — add a random suffix.
    const credentialId = `cred-${crypto.randomUUID()}`

    const { error: insertError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.credentials)
        .insert({
          id: credentialId,
          project_id: projectId,
          integration_id: integrationKey,
          name: `${provider.name} OAuth Connection`,
          auth_type: 'oauth2',
          encrypted_data: encrypted,
          is_valid: true,
          last_tested_at: new Date().toISOString(),
        })
        .select('id'),
    )

    if (insertError) {
      logger.error({ err: insertError }, 'Failed to save OAuth credential')
      return redirectWithError(url, 'Failed to save connection. Please try again.')
    }

    // Redirect to frontend credentials page with success
    const frontendUrl = appBase(url)
    return clearStateCookie(NextResponse.redirect(
      `${frontendUrl}/app?oauth=success&integration=${integrationKey}&credential_id=${credentialId}`,
    ))
  } catch (err) {
    logger.error({ err }, 'OAuth token exchange failed')
    return redirectWithError(url, 'OAuth token exchange failed')
  }
}

/** Public app origin; falls back to this request's origin (as mcp-oauth/callback does) so an unset env var never yields a relative redirect that NextResponse.redirect rejects. */
function appBase(requestUrl: URL): string {
  return (process.env.NEXT_PUBLIC_APP_URL || requestUrl.origin).replace(/\/+$/, '')
}

function clearStateCookie(response: NextResponse): NextResponse {
  response.cookies.set({ ...oauthStateCookieOptions(0), value: '' })
  return response
}

function redirectWithError(requestUrl: URL, error: string) {
  const frontendUrl = appBase(requestUrl)
  return clearStateCookie(NextResponse.redirect(
    `${frontendUrl}/app?oauth=error&message=${encodeURIComponent(error)}`,
  ))
}

// Import safeSingle locally since this route doesn't use auth (it's called by the OAuth provider)
