/** Binds an MCP OAuth sign-in to the browser that started it (same idea as the integration OAuth cookie). */
export const MCP_OAUTH_COOKIE = 'fp_mcp_oauth_state'
export const MCP_OAUTH_COOKIE_PATH = '/api/v1/mcp-oauth'

export function mcpOAuthCookieOptions(maxAge: number = 10 * 60) {
  return { name: MCP_OAUTH_COOKIE, httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: MCP_OAUTH_COOKIE_PATH, maxAge }
}

export function mcpOAuthRedirectUri(): string | null {
  const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').replace(/\/+$/, '')
  return base ? `${base}${MCP_OAUTH_COOKIE_PATH}/callback` : null
}
