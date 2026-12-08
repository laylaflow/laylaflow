import { NextRequest, NextResponse } from 'next/server'
import logger from '@/lib/logger'
import { MCP_OAUTH_COOKIE, mcpOAuthCookieOptions } from '@/lib/mcp-oauth-cookie'
import { oauthStateMatchesCookie } from '@/lib/oauth-state-cookie'
import { completeMcpOAuth, defaultFlowDeps, McpOAuthFlowError } from '@/services/mcp-oauth-flow'

/**
 * GET /api/v1/mcp-oauth/callback?code=..&state=..&iss=..
 * Called by the authorization server through the browser. The state must match the cookie set when
 * the sign-in started (so the approval cannot be forced onto another browser), is single use, and
 * everything is re-checked before tokens are stored. Only fixed, safe messages are sent back.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const state = url.searchParams.get('state')
  if (!state || state.length > 256) return done(request, 'error', 'Missing sign-in state')
  if (!oauthStateMatchesCookie(request.cookies.get(MCP_OAUTH_COOKIE)?.value, state)) {
    return done(request, 'error', 'This sign-in was not started in this browser. Start the connection again.')
  }
  try {
    const result = await completeMcpOAuth({ state, code: url.searchParams.get('code'), error: url.searchParams.get('error'), iss: url.searchParams.get('iss') }, defaultFlowDeps())
    return done(request, 'success', undefined, result.serverId)
  } catch (error) {
    if (error instanceof McpOAuthFlowError) return done(request, 'error', error.message)
    logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'MCP OAuth callback failed')
    return done(request, 'error', 'Sign-in could not be completed')
  }
}

function done(request: NextRequest, status: 'success' | 'error', message?: string, serverId?: string) {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '')
  // Fail closed: falling back to the request URL's origin derives the redirect
  // base from the Host header, which is attacker-controllable on misconfigured
  // deployments. Production must configure NEXT_PUBLIC_APP_URL; development
  // keeps the request-origin fallback so the local stack still works.
  if (!configured && process.env.NODE_ENV === 'production') {
    logger.error('NEXT_PUBLIC_APP_URL is not configured; refusing to build the MCP OAuth redirect from the request URL')
    const response = NextResponse.json(
      { success: false, error: 'Server redirect URL is not configured' },
      { status: 500 },
    )
    response.cookies.set({ ...mcpOAuthCookieOptions(0), value: '' })
    return response
  }
  const base = (configured || new URL(request.url).origin)
  const query = new URLSearchParams({ mcp_oauth: status })
  if (message) query.set('message', message.slice(0, 200))
  if (serverId) query.set('server', serverId)
  const response = NextResponse.redirect(`${base}/app?${query.toString()}`)
  response.cookies.set({ ...mcpOAuthCookieOptions(0), value: '' })
  return response
}
