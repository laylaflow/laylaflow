import { createHash } from 'node:crypto'
import { redactSensitive } from '@/lib/redaction'
import { assertSafeOutboundUrl } from '@/lib/url-safety'

/**
 * Rules for the per-organization registry of external MCP servers.
 * Everything here is pure (no database, no network) so it can be tested directly.
 * DNS-level SSRF protection happens in the routes (resolution check) and, for the
 * actual calls, in safeFetch (address pinning).
 */

export const MCP_SERVER_LIMIT_PER_ORG = 25
export const MCP_AUTH_TYPES = ['none', 'bearer_token', 'api_key', 'oauth'] as const
export type McpAuthType = typeof MCP_AUTH_TYPES[number]
export const MCP_SERVER_STATUSES = ['active', 'disabled'] as const
export type McpServerStatus = typeof MCP_SERVER_STATUSES[number]
export const DEFAULT_MCP_API_KEY_HEADER = 'X-API-Key'

// Headers a stored credential must never be written to: they control framing,
// routing, or identity of the request, or belong to the MCP transport itself.
const FORBIDDEN_AUTH_HEADERS = new Set([
  'host', 'content-length', 'content-type', 'content-encoding', 'transfer-encoding', 'connection', 'upgrade',
  'te', 'trailer', 'expect', 'accept', 'user-agent', 'cookie', 'set-cookie', 'origin', 'referer',
  'authorization', 'proxy-authorization', 'forwarded', 'via', 'x-forwarded-for', 'x-forwarded-host',
  'x-forwarded-proto', 'x-real-ip', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id',
])

export function validateAuthHeaderName(value: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(value)) return 'Header name may only contain letters, digits and hyphens'
  if (FORBIDDEN_AUTH_HEADERS.has(value.toLowerCase())) return `Header "${value}" cannot carry a credential`
  return null
}

/** Normalize and validate a server URL before it is stored. Paths are allowed (for example /mcp). */
export function normalizeMcpServerUrl(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('Server URL is not a valid URL') }
  if (url.protocol !== 'https:') throw new Error('Server URL must use https')
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Server URL must not contain credentials, query parameters, or fragments')
  }
  assertSafeOutboundUrl(url.toString())
  const normalized = url.toString()
  if (normalized.length > 500) throw new Error('Server URL is too long')
  return normalized
}

/** Auth rules for a new server. Returns the header name to store (null unless api_key). */
export function validateMcpAuthShape(authType: McpAuthType, secret: string | undefined, authHeaderName: string | undefined): { error: string } | { headerName: string | null } {
  if (authType === 'none') {
    if (secret !== undefined || authHeaderName !== undefined) return { error: 'A secret and header name cannot be set when authType is none' }
    return { headerName: null }
  }
  if (authType === 'oauth') {
    // Signing in happens afterwards, through the provider. No secret is typed in here.
    if (secret !== undefined || authHeaderName !== undefined) return { error: 'A secret and header name cannot be set when authType is oauth' }
    return { headerName: null }
  }
  if (secret === undefined) return { error: 'A secret is required for this authentication type' }
  if (authType === 'bearer_token') {
    if (authHeaderName !== undefined) return { error: 'authHeaderName only applies to api_key servers' }
    return { headerName: null }
  }
  const headerName = authHeaderName ?? DEFAULT_MCP_API_KEY_HEADER
  const headerError = validateAuthHeaderName(headerName)
  if (headerError) return { error: headerError }
  return { headerName }
}

export interface McpServerCurrent {
  server_url: string
  auth_type: McpAuthType
  auth_header_name: string | null
}

export interface McpServerPatch {
  name?: string
  description?: string
  status?: McpServerStatus
  serverUrl?: string
  authType?: McpAuthType
  authHeaderName?: string
  secret?: string
}

export type McpUpdatePlan =
  | { error: string }
  | {
      /** Columns to write, excluding encrypted_auth. */
      fields: Record<string, unknown>
      /** Set when the stored credential must be replaced. */
      newSecret?: string
      /** True when the stored credential must be cleared (auth switched to none). */
      clearSecret: boolean
    }

/**
 * Decide what an update does to the stored credential. Rules:
 * - Switching to bearer_token or api_key, or between them, needs a new secret.
 * - Moving the server to a different origin needs a new secret, so a stored
 *   credential can never be silently redirected to another host.
 * - Switching to none clears the secret and header name.
 */
export function planMcpServerUpdate(current: McpServerCurrent, patch: McpServerPatch): McpUpdatePlan {
  const fields: Record<string, unknown> = {}
  if (patch.name !== undefined) fields.name = patch.name
  if (patch.description !== undefined) fields.description = patch.description
  if (patch.status !== undefined) fields.status = patch.status

  let urlChangedOrigin = false
  if (patch.serverUrl !== undefined) {
    let normalized: string
    try { normalized = normalizeMcpServerUrl(patch.serverUrl) } catch (error) { return { error: error instanceof Error ? error.message : 'Invalid server URL' } }
    urlChangedOrigin = new URL(normalized).origin !== new URL(current.server_url).origin
    fields.server_url = normalized
  }

  const authType = patch.authType ?? current.auth_type
  const authTypeChanged = authType !== current.auth_type

  if (authType === 'none') {
    if (patch.secret !== undefined) return { error: 'A secret cannot be stored when authType is none' }
    if (patch.authHeaderName !== undefined) return { error: 'authHeaderName only applies to api_key servers' }
    if (authTypeChanged) {
      fields.auth_type = 'none'
      fields.auth_header_name = null
      return { fields, clearSecret: true }
    }
    return { fields, clearSecret: false }
  }

  if (authType === 'oauth') {
    if (patch.secret !== undefined) return { error: 'A secret cannot be stored when authType is oauth' }
    if (patch.authHeaderName !== undefined) return { error: 'authHeaderName only applies to api_key servers' }
    if (authTypeChanged) {
      fields.auth_type = 'oauth'
      fields.auth_header_name = null
      return { fields, clearSecret: true }
    }
    return { fields, clearSecret: false }
  }

  if (authType === 'bearer_token' && patch.authHeaderName !== undefined) return { error: 'authHeaderName only applies to api_key servers' }

  const needsNewSecret = authTypeChanged || urlChangedOrigin
  if (needsNewSecret && patch.secret === undefined) {
    return { error: authTypeChanged ? 'Provide the secret when changing the authentication type' : 'Provide the secret again when moving the server to a different host' }
  }

  if (authTypeChanged) fields.auth_type = authType
  if (authType === 'api_key') {
    const header = patch.authHeaderName ?? (authTypeChanged ? DEFAULT_MCP_API_KEY_HEADER : current.auth_header_name ?? DEFAULT_MCP_API_KEY_HEADER)
    const headerError = validateAuthHeaderName(header)
    if (headerError) return { error: headerError }
    if (header !== current.auth_header_name || authTypeChanged) fields.auth_header_name = header
  } else if (authTypeChanged) {
    fields.auth_header_name = null
  }
  return { fields, newSecret: patch.secret, clearSecret: false }
}

/** Columns that may be returned to clients. encrypted_auth is deliberately absent. */
export const MCP_SERVER_PUBLIC_COLUMNS = 'id,name,key,description,server_url,auth_type,auth_header_name,status,created_at,updated_at'

export function toPublicMcpServer(row: Record<string, unknown>): Record<string, unknown> {
  const { encrypted_auth: _omit, ...rest } = row
  void _omit
  return { ...rest, hasCredential: row.auth_type !== 'none' && row.auth_type !== 'oauth' }
}

export const MCP_TOOL_GRANT_LIMIT_PER_SERVER = 100
export const MCP_CALL_ARGS_MAX_BYTES = 100 * 1024

export interface McpToolGrantRow { enabled: boolean; read_only: boolean; server_url: string; agent_may_propose?: boolean }

export type RemoteToolDecision =
  | { allow: true }
  | { allow: 'approval' }
  | { allow: false; status: 403 | 409; message: string }

/**
 * Whether a remote tool call may run. Default deny. Only tools an admin enabled AND classified
 * read-only run for now; every other enabled tool is refused until approvals are connected.
 * A grant made for a different URL than the server has today is void.
 */
export function decideRemoteToolCall(serverStatus: string, serverUrl: string, grant: McpToolGrantRow | null): RemoteToolDecision {
  if (serverStatus !== 'active') return { allow: false, status: 409, message: 'This MCP server is disabled' }
  if (!grant || !grant.enabled || grant.server_url !== serverUrl) {
    return { allow: false, status: 403, message: 'This tool is not enabled for this server' }
  }
  if (!grant.read_only) return { allow: 'approval' }
  return { allow: true }
}

export const MCP_REQUEST_TTL_MS = 24 * 60 * 60 * 1000

/** Canonical JSON (sorted keys) so the same arguments always hash the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export function hashMcpArguments(args: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson(args)).digest('hex')
}

/**
 * Whether an approved request may still run: the server must be active and the tool still
 * enabled, both for the same URL the request was made against. Read-only is not required
 * here (the whole point of approval is non read-only tools).
 */
export function canRunApprovedRequest(serverStatus: string, serverUrl: string, requestUrl: string, grant: McpToolGrantRow | null): string | null {
  if (serverStatus !== 'active') return 'This MCP server is disabled'
  if (serverUrl !== requestUrl) return 'The server address changed after this request was made'
  if (!grant || !grant.enabled || grant.server_url !== serverUrl) return 'This tool is no longer enabled for this server'
  return null
}

/** Arguments after template resolution: a JSON object (or JSON text of one) within the size limit. */
export function normalizeMcpToolArguments(raw: unknown): Record<string, unknown> | null {
  let value = raw
  if (value === undefined || value === null || value === '') return {}
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { return null } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MCP_CALL_ARGS_MAX_BYTES) return null
  return value as Record<string, unknown>
}

export const MCP_APPROVAL_PREVIEW_MAX_CHARS = 2000

/**
 * What a Human Approval request records about a downstream MCP Tool node: a hash of the exact
 * final arguments (the node refuses to run if its arguments no longer match) and a readable,
 * secret-redacted preview for the reviewer. The hash covers the real values, the preview does not.
 */
export function buildMcpApprovalArguments(rawArguments: unknown): { argumentsSha256: string | null; argumentsPreview: string; argumentsTruncated: boolean } {
  const args = normalizeMcpToolArguments(rawArguments)
  if (!args) return { argumentsSha256: null, argumentsPreview: 'The arguments are not a valid JSON object, so this node will fail.', argumentsTruncated: false }
  let text: string
  try { text = JSON.stringify(redactSensitive(args), null, 2) } catch { text = '[unreadable arguments]' }
  const truncated = text.length > MCP_APPROVAL_PREVIEW_MAX_CHARS
  return { argumentsSha256: hashMcpArguments(args), argumentsPreview: truncated ? text.slice(0, MCP_APPROVAL_PREVIEW_MAX_CHARS) : text, argumentsTruncated: truncated }
}
