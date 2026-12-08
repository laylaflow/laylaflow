import { NextResponse } from 'next/server'
import { createHandlers, forbidden, rateLimited, serviceUnavailable } from '@/lib/api-handler'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { writeAuditLog } from '@/services/audit-log'
import { readBoundedRequestJson } from '@/services/http-utils'
import { handleMcpMessage, isMcpOriginAllowed, isStreamableToolCall, JSON_RPC_ERRORS } from '@/services/mcp-protocol'
import { checkMcpDailyQuota } from '@/services/mcp-quota'
import { LAYLAFLOW_MCP_TOOLS } from '@/services/mcp-tools'
import { checkRateLimit } from '@/services/rate-limiter'

const MCP_SERVER_VERSION = '1.0.0'
const MCP_MAX_REQUEST_BYTES = 256 * 1024
const MCP_RATE_LIMIT_PER_MIN = Math.max(1, Number(process.env.MCP_RATE_LIMIT_PER_MIN) || 120)

function allowedOrigins(): string[] {
  return (process.env.MCP_ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean)
}

// LaylaFlow as an MCP server: one JSON-RPC 2.0 message per POST, JSON responses.
// Auth is a service API token carrying mcp:access; each tool re-checks the
// token's own resource scopes. Only POST is exposed. A tools/call that carries a progress token and
// accepts text/event-stream is answered as a stream of progress notifications and then the result.
export const { POST } = createHandlers({
  async POST(req, ctx) {
    if (!ctx.apiTokenId) return forbidden('The MCP endpoint requires a service API token')

    if (!isMcpOriginAllowed(req.headers.get('origin'), new URL(req.url).origin, allowedOrigins())) {
      return forbidden('Origin not allowed')
    }

    try {
      const rate = await checkRateLimit(`mcp:${ctx.apiTokenId}`, MCP_RATE_LIMIT_PER_MIN, 60_000)
      if (!rate.allowed) return rateLimited(Math.ceil((rate.resetAt - Date.now()) / 1000))
    } catch (err) {
      logger.error({ err, apiTokenId: ctx.apiTokenId }, 'MCP rate limiter unavailable')
      return serviceUnavailable('Rate limiting service unavailable')
    }

    let message: unknown
    try {
      message = await readBoundedRequestJson<unknown>(req, MCP_MAX_REQUEST_BYTES)
    } catch {
      return NextResponse.json(
        { jsonrpc: '2.0', id: null, error: { code: JSON_RPC_ERRORS.parse, message: 'Invalid or oversized JSON body' } },
        { status: 400 },
      )
    }

    const wantsStream = (req.headers.get('accept') || '').includes('text/event-stream')
      && isStreamableToolCall(message)
      && (message as { id?: unknown }).id !== undefined
    const handle = (onProgress?: (n: Record<string, unknown>) => void) => handleMcpMessage(message, {
      tools: LAYLAFLOW_MCP_TOOLS,
      ctx: { orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId as string, scopes: ctx.apiTokenScopes || [] },
      serverVersion: MCP_SERVER_VERSION,
      onProgress,
      beforeToolCall: tool => checkMcpDailyQuota(ctx.apiTokenId as string, tool, checkRateLimit),
      onToolCall: async ({ tool, ok }) => {
        try {
          const ip = getClientIp(req.headers)
          await writeAuditLog({
            orgId: ctx.orgId,
            userId: ctx.userId,
            action: 'mcp.tool_call',
            resourceType: 'mcp_tool',
            resourceId: tool,
            metadata: { apiTokenId: ctx.apiTokenId, ok },
            ipAddress: ip === 'unknown' ? undefined : ip,
            userAgent: req.headers.get('user-agent') || undefined,
          })
        } catch (err) {
          logger.error({ err, tool }, 'Failed to write MCP tool-call audit log')
        }
      },
    })

    if (wantsStream) {
      // Streamable HTTP: progress notifications, then the final response, as server-sent events.
      const encoder = new TextEncoder()
      let closed = false
      let keepalive: ReturnType<typeof setInterval> | undefined
      const stop = () => { closed = true; if (keepalive) clearInterval(keepalive) }
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const write = (chunk: string) => { if (closed) return; try { controller.enqueue(encoder.encode(chunk)) } catch { stop() } }
          const send = (payload: unknown) => write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
          keepalive = setInterval(() => write(': keepalive\n\n'), 15_000)
          try {
            const outcome = await handle(send)
            if (outcome.kind === 'response') send(outcome.body)
          } catch (err) {
            logger.error({ err }, 'MCP streamed call failed')
            send({ jsonrpc: '2.0', id: (message as { id?: unknown })?.id ?? null, error: { code: JSON_RPC_ERRORS.internal, message: 'Internal error' } })
          } finally {
            const wasOpen = !closed
            stop()
            if (wasOpen) { try { controller.close() } catch { /* already closed */ } }
          }
        },
        // The client disconnected: stop writing and stop the keepalive timer.
        cancel() { stop() },
      })
      return new NextResponse(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } })
    }

    const outcome = await handle()
    if (outcome.kind === 'accepted') return new NextResponse(null, { status: 202 })
    return NextResponse.json(outcome.body)
  },
})

