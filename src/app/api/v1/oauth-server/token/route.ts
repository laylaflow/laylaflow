import { limitByIp, oauthErrorResponse, oauthJson, readOAuthBody } from '@/services/mcp-oauth-http'
import { mcpOAuthServer, OAuthError } from '@/services/mcp-oauth-server'

const str = (v: unknown) => (typeof v === 'string' ? v : '')

export async function POST(req: Request) {
  const limited = await limitByIp(req, 'mcp-oauth-token', 60)
  if (limited) return limited
  try {
    const body = await readOAuthBody(req)
    if (body.grant_type === 'authorization_code') {
      return oauthJson(await mcpOAuthServer.exchangeCode({
        code: str(body.code), clientId: str(body.client_id), redirectUri: str(body.redirect_uri), codeVerifier: str(body.code_verifier),
      }))
    }
    if (body.grant_type === 'refresh_token') {
      return oauthJson(await mcpOAuthServer.refresh({ refreshToken: str(body.refresh_token), clientId: str(body.client_id) }))
    }
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
  } catch (err) {
    return oauthErrorResponse(err)
  }
}
