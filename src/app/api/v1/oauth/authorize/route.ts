import { createHandlers, ok, badRequest, getOrgProjectIds, requireOrgRole } from '@/lib/api-handler'
import { getOAuthProvider, buildAuthorizationUrl } from '@/services/connectors/oauth-providers'
import { supabaseAdmin, TABLES } from '@/lib/db'
import crypto from 'crypto'
import type { NextResponse } from 'next/server'
import { oauthStateCookieOptions } from '@/lib/oauth-state-cookie'

/**
 * GET /api/v1/oauth/authorize?integration=slack&project_id=xxx
 * 
 * Initiates an OAuth flow. Returns the authorization URL that the
 * frontend should redirect the user to.
 * 
 * Like Make.com: user clicks "Connect Slack" → popup → OAuth screen → back to app.
 */
const handlers = createHandlers({
  async GET(_req, ctx, _params) {
    const url = new URL(_req.url)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const integrationKey = url.searchParams.get('integration')
    const projectId = url.searchParams.get('project_id')
    const reconnectCredentialId = url.searchParams.get('credential_id')

    if (!integrationKey) return badRequest('integration parameter is required')
    if (!projectId) return badRequest('project_id parameter is required')

    // Verify project belongs to org
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      return badRequest('Project not found in your organization')
    }

    if (reconnectCredentialId) {
      const { data: existing, error: credentialError } = await supabaseAdmin
        .from(TABLES.credentials)
        .select('id, project_id, integration_id, auth_type')
        .eq('id', reconnectCredentialId)
        .eq('project_id', projectId)
        .eq('integration_id', integrationKey)
        .maybeSingle()
      if (credentialError || !existing || existing.auth_type !== 'oauth2') {
        return badRequest('The OAuth credential selected for reconnection was not found in this project')
      }
    }

    const provider = getOAuthProvider(integrationKey)
    if (!provider) {
      return badRequest(`No OAuth provider configured for '${integrationKey}'`)
    }

    if (!provider.config.clientId || !provider.config.clientSecret) {
      return badRequest(
        `OAuth not configured for ${provider.name}. Set the provider's client ID and client secret environment variables on the server.`,
      )
    }

    // Generate CSRF state
    const state = crypto.randomBytes(32).toString('hex')
    const redirectUri = `${process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || ''}/api/v1/oauth/callback`

    // Store state in DB for CSRF validation (expires in 10 min)
    const { error: stateInsertError } = await supabaseAdmin.from(TABLES.oauth_states).insert({
      state,
      integration_key: integrationKey,
      project_id: projectId,
      user_id: ctx.userId,
      org_id: ctx.orgId,
      reconnect_credential_id: reconnectCredentialId,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    })
    if (stateInsertError) return badRequest('Unable to start OAuth authorization')

    const authUrl = buildAuthorizationUrl(provider, state, redirectUri)

    const response = ok({
      authorizationUrl: authUrl,
      state,
      integration: integrationKey,
      redirectUri,
    }) as NextResponse
    // Bind this attempt to the starting browser; the callback must present the same value.
    response.cookies.set({ ...oauthStateCookieOptions(), value: state })
    return response
  },
})

export const { GET } = handlers
