import { safeFetch } from '@/lib/safe-fetch'

/**
 * FlowPilot MCP client (Streamable HTTP, request/response).
 *
 * Talks to an external MCP server registered by an organization. Everything a remote server
 * returns is untrusted: sizes, counts and text are bounded, control characters are stripped,
 * redirects are never followed, and the network call goes through safeFetch (DNS pinning).
 * The network function is injectable so every rule here is unit-testable.
 *
 * Not supported yet: server-initiated requests (sampling, roots), resources, prompts, OAuth,
 * and long-lived SSE streams. An SSE response is accepted only as the reply to one request.
 */

export const MCP_CLIENT_PROTOCOL_VERSION = '2025-06-18'
export const MCP_CLIENT_TIMEOUT_MS = 15_000
export const MCP_CLIENT_MAX_RESPONSE_BYTES = 1024 * 1024
export const MCP_CLIENT_MAX_TOOLS = 100
export const MCP_CLIENT_MAX_TOOL_NAME = 128
export const MCP_CLIENT_MAX_DESCRIPTION = 1000
export const MCP_CLIENT_MAX_SCHEMA_BYTES = 16 * 1024
export const MCP_CLIENT_MAX_RESULT_TEXT = 100 * 1024

export class McpClientError extends Error {
  constructor(message: string, readonly kind: 'network' | 'protocol' | 'remote' | 'too_large' | 'auth') {
    super(message)
    this.name = 'McpClientError'
  }
}

export type McpFetch = (url: string, init: RequestInit) => Promise<Response>

export interface McpServerTarget {
  url: string
  authType: 'none' | 'bearer_token' | 'api_key'
  authHeaderName?: string | null
  /** Decrypted secret. Never logged, never placed in errors. */
  secret?: string | null
}

export interface McpClientDeps {
  fetchImpl?: McpFetch
  timeoutMs?: number
  /** Cancels the call (for example when a workflow execution is aborted). */
  signal?: AbortSignal
}

export interface RemoteMcpTool {
  name: string
  title: string | null
  description: string
  inputSchema: Record<string, unknown>
  /** Remote-declared hint only. A server can lie, so this is never used as a security decision. */
  readOnlyHint: boolean
}

export interface RemoteToolCallResult {
  isError: boolean
  text: string
  truncated: boolean
}

/** Strip control characters (keeps tab/newline) and bound the length of remote-supplied text. */
export function sanitizeRemoteText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/g, '')
  return cleaned.length > max ? `${cleaned.slice(0, max)}\u2026` : cleaned
}

export function buildMcpAuthHeaders(target: McpServerTarget): Record<string, string> {
  if (target.authType === 'none') return {}
  if (!target.secret) throw new McpClientError('Server credential is missing', 'auth')
  if (/[\r\n\0]/.test(target.secret)) throw new McpClientError('Server credential contains invalid characters', 'auth')
  if (target.authType === 'bearer_token') return { Authorization: `Bearer ${target.secret}` }
  const header = target.authHeaderName || 'X-API-Key'
  return { [header]: target.secret }
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new McpClientError('Server response is too large', 'too_large')
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new McpClientError('Server response is too large', 'too_large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Pull the JSON-RPC message with the wanted id out of an SSE body. */
export function parseSseForResponse(body: string, id: number): Record<string, unknown> | null {
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n')
    if (!data) continue
    try {
      const parsed = JSON.parse(data)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.id === id && ('result' in parsed || 'error' in parsed)) return parsed
    } catch { /* ignore non-JSON events */ }
  }
  return null
}

interface Session {
  sessionId: string | null
  protocolVersion: string
}

class McpConnection {
  private nextId = 1
  private session: Session = { sessionId: null, protocolVersion: MCP_CLIENT_PROTOCOL_VERSION }

  constructor(private readonly target: McpServerTarget, private readonly deps: McpClientDeps) {}

  private async post(body: Record<string, unknown>, expectId: number | null): Promise<Record<string, unknown> | null> {
    const fetchImpl = this.deps.fetchImpl ?? ((url, init) => safeFetch(url, init))
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.session.protocolVersion,
      'User-Agent': 'FlowPilot-MCP-Client/1.0',
      ...buildMcpAuthHeaders(this.target),
    }
    if (this.session.sessionId) headers['Mcp-Session-Id'] = this.session.sessionId

    let response: Response
    try {
      response = await fetchImpl(this.target.url, {
        method: 'POST', headers, body: JSON.stringify(body),
        signal: this.deps.signal
          ? AbortSignal.any([AbortSignal.timeout(this.deps.timeoutMs ?? MCP_CLIENT_TIMEOUT_MS), this.deps.signal])
          : AbortSignal.timeout(this.deps.timeoutMs ?? MCP_CLIENT_TIMEOUT_MS),
      })
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      if (name === 'TimeoutError' || name === 'AbortError') throw new McpClientError('Server did not respond in time', 'network')
      throw new McpClientError('Could not reach the server', 'network')
    }

    if (response.status >= 300 && response.status < 400) throw new McpClientError('Server tried to redirect, which is not allowed', 'protocol')
    if (response.status === 401 || response.status === 403) throw new McpClientError('Server rejected the credential', 'auth')
    if (expectId === null) {
      await response.body?.cancel().catch(() => undefined)
      if (response.status >= 400) throw new McpClientError(`Server returned HTTP ${response.status}`, 'remote')
      return null
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new McpClientError(`Server returned HTTP ${response.status}`, 'remote')
    }

    const sid = response.headers.get('mcp-session-id')
    if (sid && /^[\x21-\x7E]{1,256}$/.test(sid)) this.session.sessionId = sid

    const text = await readCapped(response, MCP_CLIENT_MAX_RESPONSE_BYTES)
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    let message: Record<string, unknown> | null = null
    if (contentType.includes('text/event-stream')) {
      message = parseSseForResponse(text, expectId)
    } else {
      try {
        const parsed = JSON.parse(text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) message = parsed
      } catch { /* handled below */ }
    }
    if (!message || message.id !== expectId) throw new McpClientError('Server sent an invalid MCP response', 'protocol')
    if (message.error && typeof message.error === 'object') {
      const err = message.error as Record<string, unknown>
      throw new McpClientError(`Server error: ${sanitizeRemoteText(err.message, 200) || 'unknown'}`, 'remote')
    }
    return message
  }

  async initialize(): Promise<void> {
    const id = this.nextId++
    const reply = await this.post({
      jsonrpc: '2.0', id, method: 'initialize',
      params: { protocolVersion: MCP_CLIENT_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'flowpilot', title: 'FlowPilot', version: '1.0.0' } },
    }, id)
    const result = reply?.result as Record<string, unknown> | undefined
    const version = typeof result?.protocolVersion === 'string' ? result.protocolVersion : ''
    if (!['2025-06-18', '2025-03-26', '2024-11-05'].includes(version)) {
      throw new McpClientError('Server uses an unsupported MCP protocol version', 'protocol')
    }
    this.session.protocolVersion = version
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, null)
  }

  async request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++
    const reply = await this.post({ jsonrpc: '2.0', id, method, params }, id)
    const result = reply?.result
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new McpClientError('Server sent an invalid MCP response', 'protocol')
    return result as Record<string, unknown>
  }
}

export function normalizeRemoteTools(rawTools: unknown): RemoteMcpTool[] {
  if (!Array.isArray(rawTools)) throw new McpClientError('Server sent an invalid tool list', 'protocol')
  const seen = new Set<string>()
  const tools: RemoteMcpTool[] = []
  for (const raw of rawTools.slice(0, MCP_CLIENT_MAX_TOOLS)) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Record<string, unknown>
    if (typeof t.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(t.name) || seen.has(t.name)) continue
    seen.add(t.name)
    let inputSchema: Record<string, unknown> = { type: 'object' }
    if (t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)) {
      if (Buffer.byteLength(JSON.stringify(t.inputSchema), 'utf8') <= MCP_CLIENT_MAX_SCHEMA_BYTES) inputSchema = t.inputSchema as Record<string, unknown>
    }
    const annotations = t.annotations && typeof t.annotations === 'object' ? t.annotations as Record<string, unknown> : {}
    tools.push({
      name: t.name,
      title: typeof t.title === 'string' ? sanitizeRemoteText(t.title, 200) || null : null,
      description: sanitizeRemoteText(t.description, MCP_CLIENT_MAX_DESCRIPTION),
      inputSchema,
      readOnlyHint: annotations.readOnlyHint === true,
    })
  }
  return tools
}

/** Connect, handshake and list the server's tools (follows pagination up to the tool cap). */
export async function listRemoteTools(target: McpServerTarget, deps: McpClientDeps = {}): Promise<RemoteMcpTool[]> {
  const conn = new McpConnection(target, deps)
  await conn.initialize()
  const collected: unknown[] = []
  let cursor: string | undefined
  for (let page = 0; page < 5 && collected.length < MCP_CLIENT_MAX_TOOLS; page++) {
    const result = await conn.request('tools/list', cursor ? { cursor } : {})
    if (Array.isArray(result.tools)) collected.push(...result.tools)
    cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
    if (!cursor) break
  }
  return normalizeRemoteTools(collected)
}

/**
 * Call one tool. Only text content is returned; other content types are reported as omitted.
 * This is intentionally NOT exposed over HTTP yet: it needs a per-tool allowlist and approvals.
 */
export async function callRemoteTool(target: McpServerTarget, toolName: string, args: Record<string, unknown>, deps: McpClientDeps = {}): Promise<RemoteToolCallResult> {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(toolName)) throw new McpClientError('Invalid tool name', 'protocol')
  const conn = new McpConnection(target, deps)
  await conn.initialize()
  const result = await conn.request('tools/call', { name: toolName, arguments: args })
  const parts: string[] = []
  let omitted = 0
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (item && typeof item === 'object' && (item as Record<string, unknown>).type === 'text' && typeof (item as Record<string, unknown>).text === 'string') {
        parts.push(sanitizeRemoteText((item as Record<string, unknown>).text, MCP_CLIENT_MAX_RESULT_TEXT))
      } else omitted++
    }
  }
  let text = parts.join('\n')
  if (omitted) text += `${text ? '\n' : ''}[${omitted} non-text content item(s) omitted]`
  const truncated = text.length > MCP_CLIENT_MAX_RESULT_TEXT
  return { isError: result.isError === true, text: truncated ? text.slice(0, MCP_CLIENT_MAX_RESULT_TEXT) : text, truncated }
}
