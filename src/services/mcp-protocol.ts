import { MCP_PROMPTS, MCP_RESOURCES, MCP_SERVER_INSTRUCTIONS, annotationsFor, fitToolResult, getPrompt } from './mcp-guide'

/**
 * LaylaFlow MCP server protocol core.
 *
 * Implements the request/response subset of the Model Context Protocol over a
 * single JSON-RPC 2.0 POST (Streamable HTTP, JSON responses only). It has no
 * database or network access: tools are injected, so every protocol rule,
 * scope check and error path is unit-testable.
 *
 * Resources (static guides) and prompts are served; deliberately not supported yet:
 * SSE streams, batching, sampling and server-initiated messages.
 */

export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const
export const MCP_LATEST_PROTOCOL_VERSION = MCP_SUPPORTED_PROTOCOL_VERSIONS[0]
export const MCP_MAX_TOOL_RESULT_BYTES = 100 * 1024

export const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const

export type JsonRpcId = string | number | null

export interface McpToolContext {
  orgId: string
  userId: string
  apiTokenId: string
  scopes: readonly string[]
  /** Present only when the client asked for progress and the reply can stream. Never required. */
  progress?: (update: { progress: number; total?: number; message?: string }) => void
}

export interface McpToolResult {
  /** Plain data returned to the client. It is serialized to JSON text. */
  data: unknown
}

export class McpToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'McpToolError'
  }
}

export interface McpToolDefinition {
  name: string
  title: string
  description: string
  /** JSON Schema for the tool arguments. Must be an object schema. */
  inputSchema: Record<string, unknown>
  /** Token scopes that must all be present to see or call this tool. */
  requiredScopes: readonly string[]
  /** Throws McpToolError for a client-visible tool failure. */
  run(args: Record<string, unknown>, ctx: McpToolContext): Promise<McpToolResult>
}

export type McpOutcome =
  | { kind: 'response'; body: Record<string, unknown> }
  | { kind: 'accepted' }

export interface McpCallRecord {
  tool: string
  ok: boolean
}

export interface McpHandleOptions {
  tools: readonly McpToolDefinition[]
  ctx: McpToolContext
  serverVersion: string
  /** Called once per tools/call, after it finished. Failures here are ignored. */
  onToolCall?: (record: McpCallRecord) => void | Promise<void>
  /** Asked before a tool runs. A returned text refuses the call as a tool error (used for daily limits). */
  beforeToolCall?: (tool: string) => Promise<string | null>
  /** Receives progress a tool reports, already tied to the client's progress token. */
  onProgress?: (notification: Record<string, unknown>) => void
}

function rpcError(id: JsonRpcId, code: number, message: string): McpOutcome {
  return { kind: 'response', body: { jsonrpc: '2.0', id, error: { code, message } } }
}

function rpcResult(id: JsonRpcId, result: unknown): McpOutcome {
  return { kind: 'response', body: { jsonrpc: '2.0', id, result } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function toolsVisibleTo(tools: readonly McpToolDefinition[], scopes: readonly string[]): McpToolDefinition[] {
  return tools.filter((tool) => tool.requiredScopes.every((scope) => scopes.includes(scope)))
}

function toolResultText(text: string, isError: boolean): Record<string, unknown> {
  return { content: [{ type: 'text', text }], isError }
}

export async function handleMcpMessage(raw: unknown, options: McpHandleOptions): Promise<McpOutcome> {
  if (Array.isArray(raw)) {
    return rpcError(null, JSON_RPC_ERRORS.invalidRequest, 'Batch requests are not supported')
  }
  if (!isRecord(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
    return rpcError(null, JSON_RPC_ERRORS.invalidRequest, 'Invalid JSON-RPC 2.0 message')
  }

  const hasId = Object.prototype.hasOwnProperty.call(raw, 'id')
  const rawId = raw.id
  if (hasId && typeof rawId !== 'string' && typeof rawId !== 'number') {
    return rpcError(null, JSON_RPC_ERRORS.invalidRequest, 'Request id must be a string or number')
  }

  // Notifications (no id) never get a JSON-RPC response.
  if (!hasId) return { kind: 'accepted' }
  const id = rawId as JsonRpcId
  const params = isRecord(raw.params) ? raw.params : {}
  const method = raw.method

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
    const protocolVersion = (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : MCP_LATEST_PROTOCOL_VERSION
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
      serverInfo: { name: 'laylaflow', title: 'LaylaFlow', version: options.serverVersion },
      instructions: MCP_SERVER_INSTRUCTIONS,
    })
  }

  if (method === 'ping') return rpcResult(id, {})

  if (method === 'tools/list') {
    const visible = toolsVisibleTo(options.tools, options.ctx.scopes)
    return rpcResult(id, {
      tools: visible.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { title: tool.title, ...annotationsFor(tool) },
      })),
    })
  }

  if (method === 'prompts/list') {
    return rpcResult(id, { prompts: MCP_PROMPTS.map(p => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments })) })
  }

  if (method === 'prompts/get') {
    if (typeof params.name !== 'string' || !params.name) return rpcError(id, JSON_RPC_ERRORS.invalidParams, 'Prompt name is required')
    const got = getPrompt(params.name, isRecord(params.arguments) ? params.arguments : {})
    if ('error' in got) return rpcError(id, JSON_RPC_ERRORS.invalidParams, got.error)
    return rpcResult(id, got)
  }

  if (method === 'resources/list') {
    return rpcResult(id, { resources: MCP_RESOURCES.map(({ uri, name, title, description, mimeType }) => ({ uri, name, title, description, mimeType })) })
  }

  if (method === 'resources/templates/list') return rpcResult(id, { resourceTemplates: [] })

  if (method === 'resources/read') {
    const resource = MCP_RESOURCES.find(r => r.uri === params.uri)
    if (!resource) return rpcError(id, JSON_RPC_ERRORS.invalidParams, 'Unknown resource')
    return rpcResult(id, { contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: resource.text }] })
  }

  if (method === 'tools/call') {
    const name = params.name
    if (typeof name !== 'string' || !name) {
      return rpcError(id, JSON_RPC_ERRORS.invalidParams, 'Tool name is required')
    }
    if (params.arguments !== undefined && !isRecord(params.arguments)) {
      return rpcError(id, JSON_RPC_ERRORS.invalidParams, 'Tool arguments must be an object')
    }
    // A tool the token cannot see is reported exactly like an unknown tool so
    // callers cannot probe for capabilities they were not granted.
    const tool = toolsVisibleTo(options.tools, options.ctx.scopes).find((candidate) => candidate.name === name)
    if (!tool) return rpcError(id, JSON_RPC_ERRORS.invalidParams, `Unknown tool: ${name.slice(0, 64)}`)

    if (options.beforeToolCall) {
      let refusal: string | null = null
      try { refusal = await options.beforeToolCall(tool.name) } catch { refusal = 'Limits could not be checked right now. Try again shortly.' }
      if (refusal) return rpcResult(id, toolResultText(refusal, true))
    }

    let outcome: McpOutcome
    let succeeded = false
    try {
      const meta = isRecord(params._meta) ? params._meta : {}
      const token = typeof meta.progressToken === 'string' || typeof meta.progressToken === 'number' ? meta.progressToken : null
      const toolCtx: McpToolContext = token !== null && options.onProgress
        ? { ...options.ctx, progress: (u) => { try { options.onProgress?.({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: u.progress, ...(u.total !== undefined ? { total: u.total } : {}), ...(u.message ? { message: u.message.slice(0, 300) } : {}) } }) } catch { /* progress is optional */ } } }
        : options.ctx
      const result = await tool.run((params.arguments as Record<string, unknown> | undefined) ?? {}, toolCtx)
      const fitted = fitToolResult(result.data ?? null, MCP_MAX_TOOL_RESULT_BYTES)
      if (!fitted) {
        outcome = rpcResult(id, toolResultText('Result is too large. Narrow the request, for example with a smaller limit.', true))
      } else {
        succeeded = true
        const body = toolResultText(fitted.text, false)
        // Clients on newer protocol versions read structured data directly; the text copy serves the rest.
        if (isRecord(result.data) && !Array.isArray(result.data)) body.structuredContent = JSON.parse(fitted.text)
        outcome = rpcResult(id, body)
      }
    } catch (error) {
      // Only McpToolError messages are client-safe. Anything else is hidden.
      const message = error instanceof McpToolError ? error.message : 'Tool execution failed'
      outcome = rpcResult(id, toolResultText(message, true))
    }
    try { await options.onToolCall?.({ tool: tool.name, ok: succeeded }) } catch { /* audit must not change the response */ }
    return outcome
  }

  return rpcError(id, JSON_RPC_ERRORS.methodNotFound, `Method not found: ${method.slice(0, 64)}`)
}

/**
 * Origin validation for browser-originated requests (DNS-rebinding defence from
 * the MCP transport spec). Non-browser clients send no Origin and are allowed;
 * authentication is still required separately.
 */
export function isMcpOriginAllowed(origin: string | null, requestOrigin: string, allowedOrigins: readonly string[]): boolean {
  if (!origin) return true
  return origin === requestOrigin || allowedOrigins.includes(origin)
}

/** A tools/call that carries a progress token: the only request that gains from a stream. */
export function isStreamableToolCall(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false
  const m = message as { method?: unknown; params?: { _meta?: { progressToken?: unknown } } }
  const token = m.params?._meta?.progressToken
  return m.method === 'tools/call' && (typeof token === 'string' || typeof token === 'number')
}
