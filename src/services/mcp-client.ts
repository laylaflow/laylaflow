import { safeFetch } from '@/lib/safe-fetch'

/**
 * LaylaFlow MCP client (Streamable HTTP, request/response, with a fallback to the older
 * two-endpoint HTTP+SSE transport for servers that have not moved yet).
 *
 * Talks to an external MCP server registered by an organization. Everything a remote server
 * returns is untrusted: sizes, counts and text are bounded, control characters are stripped,
 * redirects are never followed, and the network call goes through safeFetch (DNS pinning).
 * The network function is injectable so every rule here is unit-testable.
 *
 * Legacy HTTP+SSE: only tried when the first request of the modern transport is answered with
 * HTTP 400, 404 or 405 (never for 401, 403 or 5xx). The client opens the event stream, accepts the
 * message endpoint ONLY if it stays on the same origin as the server URL, posts requests there and
 * reads each reply from the stream. The stream is bounded (bytes, event size, time) and always closed.
 *
 * Not supported yet: server-initiated requests (sampling, roots), resources, prompts, and
 * long-lived streams for server-to-client messages beyond the replies this client waits for.
 */

export const MCP_CLIENT_PROTOCOL_VERSION = '2025-06-18'
export const MCP_CLIENT_TIMEOUT_MS = 15_000
export const MCP_CLIENT_MAX_RESPONSE_BYTES = 1024 * 1024
export const MCP_CLIENT_MAX_TOOLS = 100
export const MCP_CLIENT_MAX_TOOL_NAME = 128
export const MCP_CLIENT_MAX_DESCRIPTION = 1000
export const MCP_CLIENT_MAX_SCHEMA_BYTES = 16 * 1024
export const MCP_CLIENT_MAX_RESULT_TEXT = 100 * 1024

export const MCP_LEGACY_MAX_STREAM_BYTES = 2 * MCP_CLIENT_MAX_RESPONSE_BYTES
export const MCP_LEGACY_MAX_ENDPOINT_LENGTH = 2048

export class McpClientError extends Error {
  constructor(message: string, readonly kind: 'network' | 'protocol' | 'remote' | 'too_large' | 'auth', readonly httpStatus?: number) {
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

export async function readCapped(response: Response, maxBytes: number): Promise<string> {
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
      'User-Agent': 'LaylaFlow-MCP-Client/1.0',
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
      throw new McpClientError(`Server returned HTTP ${response.status}`, 'remote', response.status)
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
      params: { protocolVersion: MCP_CLIENT_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'flowpilot', title: 'LaylaFlow', version: '1.0.0' } },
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

/** Parse server-sent events incrementally. Bounded: one event may not exceed `maxEventBytes`. */
export class SseEventParser {
  private buffer = ''
  private event = ''
  private data: string[] = []
  private dataBytes = 0
  constructor(private readonly maxEventBytes: number) {}

  /** Feed text; returns the events completed by it. */
  push(chunk: string): Array<{ event: string; data: string }> {
    this.buffer += chunk
    const out: Array<{ event: string; data: string }> = []
    for (;;) {
      const m = /\r\n|\n|\r/.exec(this.buffer)
      if (!m) break
      // A lone trailing \r may be the first half of \r\n: wait for more input.
      if (m[0] === '\r' && m.index === this.buffer.length - 1) break
      const line = this.buffer.slice(0, m.index)
      this.buffer = this.buffer.slice(m.index + m[0].length)
      if (line === '') {
        if (this.data.length > 0) out.push({ event: this.event || 'message', data: this.data.join('\n') })
        this.event = ''; this.data = []; this.dataBytes = 0
        continue
      }
      if (line.startsWith(':')) continue
      const idx = line.indexOf(':')
      const field = idx === -1 ? line : line.slice(0, idx)
      const value = idx === -1 ? '' : line.slice(idx + 1).replace(/^ /, '')
      if (field === 'event') this.event = value.slice(0, 64)
      else if (field === 'data') {
        this.dataBytes += Buffer.byteLength(value, 'utf8') + 1
        if (this.dataBytes > this.maxEventBytes) throw new McpClientError('Server event is too large', 'too_large')
        this.data.push(value)
      }
    }
    if (this.buffer.length > this.maxEventBytes) throw new McpClientError('Server event is too large', 'too_large')
    return out
  }
}

/**
 * The message endpoint a legacy server announces. It must be an absolute or relative URL that
 * resolves to the SAME origin (scheme, host, port) as the server URL, with no credentials, so a
 * hostile server cannot make LaylaFlow send its credential or requests anywhere else.
 */
export function resolveLegacyEndpoint(serverUrl: string, announced: string): string {
  const value = announced.trim()
  if (!value || value.length > MCP_LEGACY_MAX_ENDPOINT_LENGTH || /[\u0000-\u001F\u007F\s\\]/.test(value)) {
    throw new McpClientError('Server announced an invalid message endpoint', 'protocol')
  }
  let base: URL, resolved: URL
  try { base = new URL(serverUrl); resolved = new URL(value, base) } catch { throw new McpClientError('Server announced an invalid message endpoint', 'protocol') }
  if (resolved.origin !== base.origin || resolved.username || resolved.password || value.startsWith('//')) {
    throw new McpClientError('Server announced a message endpoint on a different origin, which is not allowed', 'protocol')
  }
  return resolved.toString()
}

/** The older HTTP+SSE transport: GET opens an event stream, POSTs go to the announced endpoint. */
class LegacySseConnection {
  private nextId = 1
  private readonly abort = new AbortController()
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private readonly parser = new SseEventParser(MCP_CLIENT_MAX_RESPONSE_BYTES)
  private readonly queue: Array<{ event: string; data: string }> = []
  private total = 0
  private endpoint = ''
  private protocolVersion = MCP_CLIENT_PROTOCOL_VERSION

  constructor(private readonly target: McpServerTarget, private readonly deps: McpClientDeps) {}

  private get fetchImpl(): McpFetch { return this.deps.fetchImpl ?? ((url, init) => safeFetch(url, init)) }
  private get timeoutMs(): number { return this.deps.timeoutMs ?? MCP_CLIENT_TIMEOUT_MS }
  private headers(extra: Record<string, string>): Record<string, string> {
    return { 'User-Agent': 'LaylaFlow-MCP-Client/1.0', 'MCP-Protocol-Version': this.protocolVersion, ...buildMcpAuthHeaders(this.target), ...extra }
  }
  private signal(): AbortSignal {
    // The stream lives for the whole call, but never longer than three step timeouts.
    const parts = [this.abort.signal, AbortSignal.timeout(this.timeoutMs * 3)]
    if (this.deps.signal) parts.push(this.deps.signal)
    return AbortSignal.any(parts)
  }

  async close(): Promise<void> {
    this.abort.abort()
    await this.reader?.cancel().catch(() => undefined)
    this.reader = null
  }

  /** Wait for the next event from the stream, within one step timeout. */
  private async nextEvent(): Promise<{ event: string; data: string }> {
    const deadline = Date.now() + this.timeoutMs
    for (;;) {
      const queued = this.queue.shift()
      if (queued) return queued
      if (!this.reader) throw new McpClientError('Server closed the event stream', 'network')
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new McpClientError('Server did not respond in time', 'network')
      if (this.deps.signal?.aborted) throw new McpClientError('Request was cancelled', 'network')
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new McpClientError('Server did not respond in time', 'network')), remaining) })
      // The caller's cancellation must end the wait even if the stream itself does not notice it.
      const cancelled = new Promise<never>((_, reject) => { onAbort = () => reject(new McpClientError('Request was cancelled', 'network')); this.deps.signal?.addEventListener('abort', onAbort, { once: true }) })
      let chunk: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>
      try {
        chunk = await Promise.race([this.reader.read(), timeout, cancelled])
      } catch (error) {
        if (error instanceof McpClientError) throw error
        throw new McpClientError(this.deps.signal?.aborted ? 'Request was cancelled' : 'Lost the connection to the server', 'network')
      } finally { clearTimeout(timer); if (onAbort) this.deps.signal?.removeEventListener('abort', onAbort) }
      if (chunk.done) throw new McpClientError('Server closed the event stream', 'network')
      this.total += chunk.value.byteLength
      if (this.total > MCP_LEGACY_MAX_STREAM_BYTES) throw new McpClientError('Server response is too large', 'too_large')
      this.queue.push(...this.parser.push(Buffer.from(chunk.value).toString('utf8')))
    }
  }

  async open(): Promise<void> {
    let response: Response
    try {
      response = await this.fetchImpl(this.target.url, { method: 'GET', headers: this.headers({ Accept: 'text/event-stream' }), signal: this.signal() })
    } catch { throw new McpClientError('Could not reach the server', 'network') }
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel().catch(() => undefined); throw new McpClientError('Server tried to redirect, which is not allowed', 'protocol') }
    if (response.status === 401 || response.status === 403) { await response.body?.cancel().catch(() => undefined); throw new McpClientError('Server rejected the credential', 'auth') }
    if (!response.ok || !response.body || !(response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      await response.body?.cancel().catch(() => undefined)
      throw new McpClientError('Server does not speak a supported MCP transport', 'protocol')
    }
    this.reader = response.body.getReader()
    for (;;) {
      const event = await this.nextEvent()
      if (event.event === 'endpoint') { this.endpoint = resolveLegacyEndpoint(this.target.url, event.data); return }
      // Anything before the endpoint announcement is ignored.
    }
  }

  private async post(body: Record<string, unknown>): Promise<void> {
    let response: Response
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST', headers: this.headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }),
        body: JSON.stringify(body), signal: this.signal(),
      })
    } catch { throw new McpClientError('Could not reach the server', 'network') }
    await response.body?.cancel().catch(() => undefined)
    if (response.status >= 300 && response.status < 400) throw new McpClientError('Server tried to redirect, which is not allowed', 'protocol')
    if (response.status === 401 || response.status === 403) throw new McpClientError('Server rejected the credential', 'auth')
    if (!response.ok) throw new McpClientError(`Server returned HTTP ${response.status}`, 'remote')
  }

  private async call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++
    await this.post({ jsonrpc: '2.0', id, method, params })
    for (;;) {
      const event = await this.nextEvent()
      if (event.event !== 'message') continue
      let message: unknown
      try { message = JSON.parse(event.data) } catch { continue }
      if (!message || typeof message !== 'object' || Array.isArray(message) || (message as Record<string, unknown>).id !== id) continue
      const reply = message as Record<string, unknown>
      if (reply.error && typeof reply.error === 'object') {
        throw new McpClientError(`Server error: ${sanitizeRemoteText((reply.error as Record<string, unknown>).message, 200) || 'unknown'}`, 'remote')
      }
      if (!('result' in reply)) continue
      return reply
    }
  }

  async initialize(): Promise<void> {
    await this.open()
    const reply = await this.call('initialize', { protocolVersion: MCP_CLIENT_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'flowpilot', title: 'LaylaFlow', version: '1.0.0' } })
    const result = reply.result as Record<string, unknown> | undefined
    const version = typeof result?.protocolVersion === 'string' ? result.protocolVersion : ''
    if (!['2025-06-18', '2025-03-26', '2024-11-05'].includes(version)) throw new McpClientError('Server uses an unsupported MCP protocol version', 'protocol')
    this.protocolVersion = version
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  }

  async request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await this.call(method, params)
    const result = reply.result
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new McpClientError('Server sent an invalid MCP response', 'protocol')
    return result as Record<string, unknown>
  }
}

interface McpSession { initialize(): Promise<void>; request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>; close?(): Promise<void> }

/**
 * Modern transport first. Only an HTTP 400/404/405 answer to the very first request means "this
 * server does not speak it", and only then is the legacy transport tried. Authentication failures,
 * server errors and network errors are reported as they are and never trigger a second attempt.
 */
async function openSession(target: McpServerTarget, deps: McpClientDeps): Promise<McpSession> {
  const modern = new McpConnection(target, deps)
  try {
    await modern.initialize()
    return modern
  } catch (error) {
    if (!(error instanceof McpClientError) || error.kind !== 'remote' || ![400, 404, 405].includes(error.httpStatus ?? 0)) throw error
  }
  const legacy = new LegacySseConnection(target, deps)
  try {
    await legacy.initialize()
    return legacy
  } catch (error) {
    await legacy.close()
    throw error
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
  const conn = await openSession(target, deps)
  try {
    const collected: unknown[] = []
    let cursor: string | undefined
    for (let page = 0; page < 5 && collected.length < MCP_CLIENT_MAX_TOOLS; page++) {
      const result = await conn.request('tools/list', cursor ? { cursor } : {})
      if (Array.isArray(result.tools)) collected.push(...result.tools)
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
      if (!cursor) break
    }
    return normalizeRemoteTools(collected)
  } finally { await conn.close?.() }
}

/**
 * Call one tool. Only text content is returned; other content types are reported as omitted.
 * This is intentionally NOT exposed over HTTP yet: it needs a per-tool allowlist and approvals.
 */
export async function callRemoteTool(target: McpServerTarget, toolName: string, args: Record<string, unknown>, deps: McpClientDeps = {}): Promise<RemoteToolCallResult> {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(toolName)) throw new McpClientError('Invalid tool name', 'protocol')
  const conn = await openSession(target, deps)
  let result: Record<string, unknown>
  try { result = await conn.request('tools/call', { name: toolName, arguments: args }) } finally { await conn.close?.() }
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
