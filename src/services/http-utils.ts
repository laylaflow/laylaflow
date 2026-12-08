const DEFAULT_MAX_JSON_BYTES = 2 * 1024 * 1024

export async function readBoundedText(
  response: Response,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
): Promise<string> {
  const contentLength = Number(response.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new Error('Response exceeds configured size limit')
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error('Response exceeds configured size limit')
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel('Response exceeds configured size limit').catch(() => undefined)
        throw new Error('Response exceeds configured size limit')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder('utf-8', { fatal: true }).decode(merged)
}

export async function readBoundedJson<T = Record<string, unknown>>(
  response: Response,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
): Promise<T> {
  const text = await readBoundedText(response, maxBytes)
  if (!text.trim()) return {} as T
  const value = JSON.parse(text) as unknown
  if (value === null || value === undefined) throw new Error('Response JSON must not be null')
  return value as T
}

/** Read bounded JSON or text responses from generic REST connectors. */
export async function readBoundedData(
  response: Response,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
): Promise<unknown> {
  const text = await readBoundedText(response, maxBytes)
  if (!text.trim()) return {}
  try { return JSON.parse(text) as unknown } catch { return text }
}

const DEFAULT_MAX_REQUEST_JSON_BYTES = 2 * 1024 * 1024

export class RequestBodyTooLargeError extends Error {
  readonly code = 'REQUEST_BODY_TOO_LARGE'
  constructor() {
    super('Request body exceeds configured size limit')
    this.name = 'RequestBodyTooLargeError'
  }
}

export class InvalidRequestBodyError extends Error {
  readonly code = 'INVALID_REQUEST_BODY'
  constructor(message = 'Request body is invalid') {
    super(message)
    this.name = 'InvalidRequestBodyError'
  }
}

/** Read JSON with a streaming byte limit so oversized bodies are rejected before buffering. */
export async function readBoundedRequestJson<T = Record<string, unknown>>(
  request: Request,
  maxBytes = DEFAULT_MAX_REQUEST_JSON_BYTES,
): Promise<T> {
  const contentLength = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new RequestBodyTooLargeError()
  }
  if (!request.body) throw new InvalidRequestBodyError('Request body is required')

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel('Request body exceeds configured size limit').catch(() => undefined)
        throw new RequestBodyTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new InvalidRequestBodyError('Request body must contain valid UTF-8 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidRequestBodyError('Request body must be a JSON object')
  }
  return parsed as T
}

/**
 * Read a request body RAW (no JSON parsing) with a hard byte cap. Payment
 * webhooks need the exact bytes the provider signed — re-serializing JSON
 * would change them — so signature verification consumes this string.
 * Mirrors the size contract of readBoundedRequestJson (content-length
 * pre-check, streaming read with an enforced cap).
 */
export async function readRawBodyWithLimit(request: Request, maxBytes: number): Promise<string> {
  const contentLength = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('Request body exceeds configured size limit')
  }
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel('Request body exceeds configured size limit').catch(() => undefined)
        throw new Error('Request body exceeds configured size limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
