import { NextResponse } from 'next/server'
import { getClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { OAuthError } from '@/services/mcp-oauth-server'
import { checkRateLimit } from '@/services/rate-limiter'
import { readRawBodyWithLimit, RequestBodyTooLargeError } from '@/services/http-utils'

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

export function oauthJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export function oauthErrorResponse(err: unknown) {
  if (err instanceof OAuthError) return oauthJson({ error: err.code, error_description: err.message }, err.status)
  logger.error({ err }, 'OAuth server error')
  return oauthJson({ error: 'server_error', error_description: 'Something went wrong' }, 500)
}

/** Per-address limit for the open endpoints. Returns a response when the caller is over it. */
export async function limitByIp(req: Request, bucket: string, perWindow: number, windowMs = 60_000): Promise<NextResponse | null> {
  try {
    const ip = getClientIp(req.headers)
    const result = await checkRateLimit(`${bucket}:${ip}`, perWindow, windowMs)
    if (!result.allowed) return oauthJson({ error: 'temporarily_unavailable', error_description: 'Too many requests' }, 429)
    return null
  } catch (err) {
    logger.error({ err }, 'OAuth rate limiter unavailable')
    return oauthJson({ error: 'temporarily_unavailable', error_description: 'Try again shortly' }, 503)
  }
}

/** Reads a small JSON or form-encoded body into a flat string map. */
export async function readOAuthBody(req: Request): Promise<Record<string, unknown>> {
  let text: string
  try {
    text = await readRawBodyWithLimit(req, 16 * 1024)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw new OAuthError('invalid_request', 'Request body too large')
    throw new OAuthError('invalid_request', 'Invalid request body')
  }
  const type = req.headers.get('content-type') || ''
  if (type.includes('application/json')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch { /* fall through */ }
    throw new OAuthError('invalid_request', 'Invalid JSON body')
  }
  return Object.fromEntries(new URLSearchParams(text))
}
