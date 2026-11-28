import { createHandlers, badRequest, forbidden, ok, type AuthContext } from '@/lib/api-handler'
import { mcpOAuthServer, OAuthError, OAUTH_DEFAULT_SCOPES, OAUTH_OPTIONAL_SCOPES } from '@/services/mcp-oauth-server'

function requestFields(source: URLSearchParams | Record<string, unknown>) {
  const get = (k: string) => {
    const v = source instanceof URLSearchParams ? source.get(k) : source[k]
    return typeof v === 'string' ? v : ''
  }
  return {
    clientId: get('client_id'), redirectUri: get('redirect_uri'), responseType: get('response_type'),
    codeChallenge: get('code_challenge'), codeChallengeMethod: get('code_challenge_method'), scope: get('scope') || undefined, state: get('state'),
  }
}

function refuseNonPerson(ctx: AuthContext) {
  // An assistant's own token must never be able to approve another connection.
  return ctx.apiTokenId ? forbidden('Only a signed-in person can approve an assistant') : null
}

export const { GET, POST } = createHandlers({
  // What the consent page shows: the app name, where it returns to and the scopes it asks for.
  async GET(req, ctx) {
    const denied = refuseNonPerson(ctx)
    if (denied) return denied
    const f = requestFields(new URL(req.url).searchParams)
    try {
      const { client, requestedScopes } = await mcpOAuthServer.describeAuthorization(f)
      return ok({
        clientName: client.clientName,
        returnsTo: new URL(f.redirectUri).origin,
        canApprove: ctx.role === 'owner' || ctx.role === 'admin',
        defaultScopes: OAUTH_DEFAULT_SCOPES.filter(s => requestedScopes.includes(s)),
        optionalScopes: OAUTH_OPTIONAL_SCOPES.filter(s => requestedScopes.includes(s)),
      })
    } catch (err) {
      if (err instanceof OAuthError) return badRequest(err.message)
      throw err
    }
  },

  // The person approved or declined. Returns the address to send the browser back to.
  async POST(req, ctx) {
    const denied = refuseNonPerson(ctx)
    if (denied) return denied
    let body: Record<string, unknown>
    try { body = await req.json() as Record<string, unknown> } catch { return badRequest('Invalid JSON body') }
    const f = requestFields(body)
    try {
      const { requestedScopes } = await mcpOAuthServer.describeAuthorization(f)
      const back = new URL(f.redirectUri)
      if (f.state) back.searchParams.set('state', f.state)
      if (body.approve !== true) {
        back.searchParams.set('error', 'access_denied')
        return ok({ redirectTo: back.toString() })
      }
      const granted = Array.isArray(body.grantedScopes) ? body.grantedScopes.map(String) : []
      if (!granted.every(s => requestedScopes.includes(s))) return badRequest('You can only grant scopes the app asked for')
      const code = await mcpOAuthServer.issueCode({
        userId: ctx.userId, orgId: ctx.orgId, clientId: f.clientId, redirectUri: f.redirectUri, codeChallenge: f.codeChallenge, grantedScopes: granted,
      })
      back.searchParams.set('code', code)
      return ok({ redirectTo: back.toString() })
    } catch (err) {
      if (err instanceof OAuthError) return err.status === 403 ? forbidden(err.message) : badRequest(err.message)
      throw err
    }
  },
})
