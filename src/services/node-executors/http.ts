import { assertSafeOutboundUrl, UnsafeUrlError } from '@/lib/url-safety'
import { safeFetch } from '@/lib/safe-fetch'
import { stableActionKey } from './shared'
import {
  PAGINATION_LIMITS, applyQueryParams, encodeRequestBody, extractPageItems, planNextPage, readBodyType, readPaginationConfig,
  readResponseFormat, shapeResponse, validatePaginationConfig,
} from '@/lib/http-request-options'
import { runGuardedProviderWrite, type GuardLedger } from './guarded-provider-write'
import type { NodeExecutor, NodeExecutorOutput } from './types'

type ExecuteArgs = Parameters<NodeExecutor['execute']>[0]

/** One request, with every safety check. Pagination calls this once per page. */
async function executeSingle({ node, signal, executionId, context }: ExecuteArgs) {
  {
    const { url: rawUrl, method = 'GET', headers = {}, body, timeout, query } = node.data as Record<string, unknown>
    const withQuery = applyQueryParams(String(rawUrl), query)
    if (!withQuery.ok) return { output: {}, error: { message: withQuery.message, code: 'INVALID_QUERY', retryable: false }, durationMs: 0 }
    const url = withQuery.url
    const normalizedMethod = String(method).toUpperCase()
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(normalizedMethod)) {
      return { output: {}, error: { message: `Unsupported HTTP method: ${normalizedMethod}`, code: 'INVALID_METHOD', retryable: false }, durationMs: 0 }
    }

    // AUDIT-004-class fix: this is the generic "make an HTTP request to any
    // URL" node — letting a workflow call arbitrary public endpoints is the
    // intended feature, not a bug. But without any restriction, it's also
    // the single most direct SSRF vector in the whole platform: a workflow
    // author (or a shared/copied workflow template from an untrusted
    // source) can make the server's own network access probe or attack
    // internal infrastructure, cloud metadata endpoints, etc. Block just
    // the private/internal-range and metadata targets here, the same as
    // everywhere else in the app — this still allows both http:// and
    // https:// to any public host, so it shouldn't affect legitimate
    // automations. If this node is specifically meant to reach an
    // internal/self-hosted endpoint the platform itself runs on (a
    // different trust model than public APIs), that's a product decision
    // this fix does not make — flagging rather than assuming.
    try {
      assertSafeOutboundUrl(String(url), { allowHttp: true })
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return {
          output: {},
          error: { message: `Blocked request: ${err.message}`, code: 'UNSAFE_URL', retryable: false },
          durationMs: 0,
        }
      }
      throw err
    }

    // Apply the node's own timeout only when one was configured, capped at 5 minutes.
    // The engine always passes its own signal, so the old `signal ?? timeout` form never
    // applied this setting. Without a configured value the engine's node timeout governs,
    // exactly as before.
    const requestedTimeout = Number(timeout)
    const configuredTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.min(requestedTimeout, 300000) : undefined
    // The node-execution row ID changes if a node is re-entered after a
    // recoverable interruption. Derive the provider key from the durable
    // execution + workflow node identity instead, so retries of this same
    // logical action reuse the same key. This is best-effort protection only:
    // the receiving provider must honor Idempotency-Key for deduplication.
    // A for_each loop runs this node once per item in one execution: the loop index keeps each item's key distinct.
    const loopSuffix = typeof context.index === 'number' ? `:loop${context.index}` : ''
    const idempotencyKey = ['POST', 'PUT', 'PATCH'].includes(normalizedMethod) && executionId
      ? stableActionKey(executionId, node.id, `http:${normalizedMethod}${loopSuffix}`)
      : undefined

    const fetchHeaders: Record<string, string> = {}
    const forbiddenHeaders = new Set([
      'connection', 'content-length', 'host', 'keep-alive', 'proxy-authenticate',
      'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
    ])
    const secretHeaders = new Set(['authorization', 'x-api-key', 'api-key', 'cookie', 'set-cookie', 'proxy-authorization'])
    if (typeof headers === 'object' && headers !== null) {
      const entries = Object.entries(headers)
      if (entries.some(([key]) => secretHeaders.has(key.toLowerCase()))) {
        return { output: {}, error: { message: 'Sensitive authentication headers cannot be stored in workflow definitions. Use an authenticated custom connector instead.', code: 'SECRET_HEADER_IN_WORKFLOW', retryable: false }, durationMs: 0 }
      }
      if (entries.length > 100) {
        return { output: {}, error: { message: 'HTTP request contains too many headers', code: 'TOO_MANY_HEADERS', retryable: false }, durationMs: 0 }
      }
      let headerBytes = 0
      for (const [k, v] of entries) {
        if (forbiddenHeaders.has(k.toLowerCase()) || typeof v !== 'string') continue
        headerBytes += Buffer.byteLength(k, 'utf8') + Buffer.byteLength(v, 'utf8')
        if (headerBytes > 32 * 1024) {
          return { output: {}, error: { message: 'HTTP request headers exceed the 32 KiB limit', code: 'HEADERS_TOO_LARGE', retryable: false }, durationMs: 0 }
        }
        fetchHeaders[k] = v
      }
    }
    if (idempotencyKey) fetchHeaders['Idempotency-Key'] = idempotencyKey

    const start = Date.now()
    let requestBody: string | undefined
    if (body !== undefined && body !== null) {
      // Body type: json (default, as before), form (name=value pairs) or text. An object body is serialised as
      // JSON; without a Content-Type fetch sends it as text/plain and most JSON APIs reject or ignore it.
      // An explicit header always wins.
      const encoded = encodeRequestBody(body, readBodyType((node.data as Record<string, unknown>).bodyType))
      if (!encoded.ok) return { output: {}, error: { message: encoded.message, code: 'INVALID_BODY', retryable: false }, durationMs: 0 }
      requestBody = encoded.body
      if (encoded.contentType && !Object.keys(fetchHeaders).some(key => key.toLowerCase() === 'content-type')) {
        fetchHeaders['Content-Type'] = encoded.contentType
      }
      const requestBytes = Buffer.byteLength(requestBody ?? '', 'utf8')
      if (requestBytes > 2 * 1024 * 1024) {
        return {
          output: {},
          error: { message: 'HTTP request body exceeds the 2 MiB limit', code: 'REQUEST_TOO_LARGE', retryable: false },
          durationMs: 0,
        }
      }
    }
    // safeFetch resolves the host once, validates every answer and connects to that exact IP,
    // so the destination cannot change between the safety check and the request (DNS rebinding).
    let response: Response
    try {
      response = await safeFetch(String(url), {
        method: normalizedMethod,
        headers: fetchHeaders,
        body: requestBody,
        signal: signal && configuredTimeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(configuredTimeoutMs)])
          : signal ?? AbortSignal.timeout(configuredTimeoutMs ?? 30000),
      }, { allowHttp: true })
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return { output: {}, error: { message: `Blocked request: ${err.message}`, code: 'UNSAFE_URL', retryable: false }, durationMs: Date.now() - start }
      }
      // Once safeFetch has been invoked, a transport failure cannot prove
      // that a write never reached the remote server. Preserve that uncertainty
      // instead of letting the node runner turn it into a retryable error.
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(normalizedMethod)) {
        return {
          output: {},
          error: {
            message: 'HTTP write request failed before a definitive response was received; the external outcome may be unknown. Reconcile the target system before retrying.',
            code: 'PROVIDER_OUTCOME_UNKNOWN',
            retryable: false,
          },
          durationMs: Date.now() - start,
        }
      }
      throw err
    }
    const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(normalizedMethod)
    if (response.status >= 300 && response.status < 400) {
      return {
        output: isWrite ? { status: response.status } : {},
        error: isWrite
          ? { message: 'HTTP write returned a redirect without a definitive action result; the external outcome may be unknown. Reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
          : { message: 'HTTP redirects are not followed because request headers may contain credentials', code: 'HTTP_REDIRECT_BLOCKED', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    // A 5xx response to a write is not proof that the provider rejected
    // the side effect: the remote system may have committed it before failing
    // while constructing or transmitting the response. Do not checkpoint this
    // as success or allow an automatic retry to duplicate the action.
    if (isWrite && response.status >= 500) {
      return {
        output: { status: response.status },
        error: {
          message: 'HTTP provider returned a server error for a write operation; the external outcome may be unknown. Reconcile the target system before retrying.',
          code: 'PROVIDER_OUTCOME_UNKNOWN',
          retryable: false,
        },
        durationMs: Date.now() - start,
      }
    }

    const maxResponseBytes = 2 * 1024 * 1024
    const contentLength = response.headers.get('content-length')
    if (contentLength && Number.isFinite(Number(contentLength)) && Number(contentLength) > maxResponseBytes) {
      return {
        output: isWrite ? { status: response.status } : {},
        error: isWrite
          ? { message: 'HTTP write response exceeds the 2 MiB limit and cannot be fully inspected; the external outcome may be unknown. Reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
          : { message: 'HTTP response exceeds the 2 MiB limit', code: 'RESPONSE_TOO_LARGE', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    const reader = response.body?.getReader()
    let text = ''
    if (reader) {
      const decoder = new TextDecoder()
      let bytes = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > maxResponseBytes) {
            await reader.cancel()
            return {
              output: isWrite ? { status: response.status } : {},
              error: isWrite
                ? { message: 'HTTP write response exceeds the 2 MiB limit and cannot be fully inspected; the external outcome may be unknown. Reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
                : { message: 'HTTP response exceeds the 2 MiB limit', code: 'RESPONSE_TOO_LARGE', retryable: false },
              durationMs: Date.now() - start,
            }
          }
          text += decoder.decode(value, { stream: true })
        }
        text += decoder.decode()
      } catch (err) {
        if (isWrite) {
          return {
            output: { status: response.status },
            error: {
              message: 'HTTP write response could not be read completely; the external outcome may be unknown. Reconcile the target system before retrying.',
              code: 'PROVIDER_OUTCOME_UNKNOWN',
              retryable: false,
            },
            durationMs: Date.now() - start,
          }
        }
        throw err
      } finally {
        reader.releaseLock()
      }
    } else {
      try {
        text = await response.text()
      } catch (err) {
        if (isWrite) {
          return {
            output: { status: response.status },
            error: {
              message: 'HTTP write response could not be read completely; the external outcome may be unknown. Reconcile the target system before retrying.',
              code: 'PROVIDER_OUTCOME_UNKNOWN',
              retryable: false,
            },
            durationMs: Date.now() - start,
          }
        }
        throw err
      }
      if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) return {
        output: isWrite ? { status: response.status } : {},
        error: isWrite
          ? { message: 'HTTP write response exceeds the 2 MiB limit and cannot be fully inspected; the external outcome may be unknown. Reconcile the target system before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
          : { message: 'HTTP response exceeds the 2 MiB limit', code: 'RESPONSE_TOO_LARGE', retryable: false },
        durationMs: Date.now() - start,
      }
    }

    const shaped = shapeResponse(text, readResponseFormat((node.data as Record<string, unknown>).responseFormat))
    if (!shaped.ok) {
      // A successful HTTP status is the provider's acknowledgement that the
      // write was accepted. A non-JSON response body must not turn that
      // acknowledged write into a failed ledger claim that can be sent again.
      // Preserve the raw body for downstream inspection instead.
      if (isWrite && response.status >= 200 && response.status < 300) {
        return { output: { status: response.status, data: text }, durationMs: Date.now() - start }
      }
      return { output: { status: response.status, data: text }, error: { message: shaped.message, code: 'RESPONSE_NOT_JSON', retryable: false }, durationMs: Date.now() - start }
    }
    const data: unknown = shaped.data
    const responseHeaders: Record<string, string> = {}
    const sensitiveResponseHeaders = new Set([
      'set-cookie', 'set-cookie2', 'authorization', 'proxy-authenticate', 'proxy-authorization', 'www-authenticate',
    ])
    for (const [key, value] of response.headers.entries()) {
      if (sensitiveResponseHeaders.has(key.toLowerCase())) continue
      responseHeaders[key] = value
    }
    return {
      output: { status: response.status, data, headers: responseHeaders },
      durationMs: Date.now() - start,
    }
  }
}

/**
 * A write goes through the exactly-once ledger: a repeat of the same write in the same run returns the
 * recorded result, and a write whose outcome is unknown is refused until someone reconciles it.
 */
async function executeGuardedWrite(args: ExecuteArgs, method: string, ledger?: GuardLedger): Promise<NodeExecutorOutput> {
  const started = Date.now()
  const data = args.node.data as Record<string, unknown>
  const guarded = await runGuardedProviderWrite({
    ledger,
    input: args,
    integration: 'http_request',
    operation: method,
    credentialId: '',
    guarded: true,
    started,
    payload: { method, url: data.url, query: data.query, bodyType: data.bodyType, body: data.body, headers: data.headers },
  }, async () => {
    const out = await executeSingle(args)
    return { error: out.error?.message, code: out.error?.code, retryable: out.error?.retryable, data: out.output, out }
  })
  return 'refused' in guarded ? guarded.refused : guarded.result.out
}

export function createHttpRequestExecutor(deps: { ledger?: GuardLedger } = {}): NodeExecutor {
  return {
  type: 'http_request',
  async execute(args) {
    const data = args.node.data as Record<string, unknown>
    const config = readPaginationConfig(data.pagination)
    const method = String(data.method ?? 'GET').toUpperCase()
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return executeGuardedWrite(args, method, deps.ledger)
    // Only reads are paged: repeating a write to fetch "the next page" could repeat a side effect.
    if (config.mode === 'off') return executeSingle(args)
    const problems = validatePaginationConfig(config)
    if (problems.length > 0) return { output: {}, error: { message: problems[0], code: 'INVALID_PAGINATION', retryable: false }, durationMs: 0 }

    const started = Date.now()
    const items: unknown[] = []
    let currentUrl = String(data.url)
    let pageQuery: Record<string, unknown> | undefined = data.query && typeof data.query === 'object' && !Array.isArray(data.query) ? { ...(data.query as Record<string, unknown>) } : undefined
    let pages = 0
    let truncated = false
    let last: { status?: unknown; headers?: Record<string, string> } = {}
    const seen = new Set<string>()
    while (pages < config.maxPages) {
      if (args.signal?.aborted) return { output: {}, error: { message: 'The request was cancelled', code: 'EXECUTION_ABORTED', retryable: false }, durationMs: Date.now() - started }
      const pageNode = { ...args.node, data: { ...data, url: currentUrl, query: pageQuery } }
      const result = await executeSingle({ ...args, node: pageNode })
      if (result.error) return { ...result, output: pages > 0 ? { ...result.output, pagesFetched: pages, partial: items } : result.output, durationMs: Date.now() - started }
      const output = result.output as { status: number; data: unknown; headers: Record<string, string> }
      const extracted = extractPageItems(output.data, config.itemsPath)
      if (!extracted.ok) return { output: { status: output.status, data: output.data }, error: { message: extracted.message, code: 'PAGINATION_ITEMS_NOT_FOUND', retryable: false }, durationMs: Date.now() - started }
      pages++
      last = output
      for (const item of extracted.items) {
        if (items.length >= PAGINATION_LIMITS.maxItems) { truncated = true; break }
        items.push(item)
      }
      if (truncated) break
      const next = planNextPage(config, { data: output.data, headers: output.headers, itemCount: extracted.items.length }, { pagesFetched: pages, received: items.length }, currentUrl)
      if (!next) break
      if (next.url) {
        // A page that points back at one already fetched would loop; stop instead.
        if (seen.has(next.url) || next.url === currentUrl) break
        seen.add(currentUrl)
        currentUrl = next.url
        pageQuery = undefined
      } else if (next.query) {
        const merged = { ...(pageQuery ?? {}), ...next.query }
        const signature = JSON.stringify(merged)
        if (seen.has(signature)) break
        seen.add(signature)
        pageQuery = merged
      }
      if (pages >= config.maxPages) truncated = true
    }
    return {
      output: { status: last.status, data: items, headers: last.headers, pages, itemCount: items.length, truncated },
      durationMs: Date.now() - started,
    }
  },
  }
}

export const httpRequestExecutor: NodeExecutor = createHttpRequestExecutor()
