import { MCP_ENDPOINT_PATH } from '@/lib/api-token-scopes'
export { appBaseUrl, protectedResourceMetadataUrl } from '@/lib/app-base-url'
import { OAUTH_ALLOWED_SCOPES } from '@/services/mcp-oauth-server'

export function protectedResourceMetadata(base: string) {
  return {
    resource: `${base}${MCP_ENDPOINT_PATH}`,
    authorization_servers: [base],
    scopes_supported: OAUTH_ALLOWED_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'LaylaFlow',
  }
}

export function authorizationServerMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/connect/authorize`,
    token_endpoint: `${base}/api/v1/oauth-server/token`,
    registration_endpoint: `${base}/api/v1/oauth-server/register`,
    scopes_supported: OAUTH_ALLOWED_SCOPES,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
  }
}
