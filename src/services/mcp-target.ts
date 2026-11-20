import { decryptCredentialAsync } from './credential-vault'
import { z } from 'zod'
import { McpClientError, type McpServerTarget } from './mcp-client'
import { defaultOAuthConnectionDeps, getMcpAccessToken } from './mcp-oauth-connection'

export class McpCredentialError extends Error {
  constructor(message: string) { super(message); this.name = 'McpCredentialError' }
}

export interface McpServerAuthRow {
  id: string
  server_url: string
  auth_type: 'none' | 'bearer_token' | 'api_key' | 'oauth'
  auth_header_name: string | null
  encrypted_auth: string | null
}

const McpServerAuthRowSchema = z.object({
  id: z.string().min(1),
  server_url: z.string().min(1),
  auth_type: z.enum(['none', 'bearer_token', 'api_key', 'oauth']),
  auth_header_name: z.string().nullable(),
  encrypted_auth: z.string().nullable(),
})

/**
 * AUDIT fix: routes used to cast unvalidated DB rows to McpServerAuthRow with
 * `as unknown as` before handing them to resolveMcpTarget — a security
 * boundary trusting an unverified shape. Parse (and fail closed) instead.
 * Extra columns (e.g. status) are ignored, like any zod object parse.
 */
export function parseMcpServerAuthRow(row: unknown): McpServerAuthRow {
  return McpServerAuthRowSchema.parse(row)
}

export const UNREADABLE_CREDENTIAL_MESSAGE = 'Stored credential could not be read. Re-enter it and try again.'

/**
 * The one place that turns a registered server into something the client can call. An OAuth
 * server is sent as a bearer token (a fresh one, renewed when needed), so the client itself needs
 * no OAuth knowledge. Errors carry only messages written by us, never token text.
 */
export async function resolveMcpTarget(orgId: string, server: McpServerAuthRow, signal?: AbortSignal): Promise<McpServerTarget> {
  if (server.auth_type === 'none') return { url: server.server_url, authType: 'none', authHeaderName: null, secret: null }
  if (server.auth_type === 'oauth') {
    const token = await getMcpAccessToken(orgId, { id: server.id, server_url: server.server_url }, defaultOAuthConnectionDeps(signal))
    return { url: server.server_url, authType: 'bearer_token', authHeaderName: null, secret: token }
  }
  try {
    const decrypted = await decryptCredentialAsync(String(server.encrypted_auth))
    const secret = typeof decrypted.secret === 'string' ? decrypted.secret : null
    return { url: server.server_url, authType: server.auth_type, authHeaderName: server.auth_header_name, secret }
  } catch { throw new McpCredentialError(UNREADABLE_CREDENTIAL_MESSAGE) }
}

export const isMcpCredentialFailure = (error: unknown): error is McpClientError | McpCredentialError =>
  error instanceof McpCredentialError || (error instanceof McpClientError && error.kind === 'auth')
