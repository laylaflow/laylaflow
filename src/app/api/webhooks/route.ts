import { NextRequest, NextResponse } from 'next/server'
import { getClientIp as resolveClientIp } from '@/lib/client-ip'
import logger from '@/lib/logger'
import { handleIncomingWebhook } from '@/services/webhook-handler'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { metaEndpointVerifyToken, verifyMetaVerifyToken } from '@/services/webhook-signatures'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkIpRateLimit, checkRateLimit } from '@/services/rate-limiter'
import { rateLimitSubject, UNRESOLVED_CLIENT_CEILING_PER_MIN } from '@/lib/rate-limit-subject'

// AUDIT-006 fix: this endpoint is intentionally unauthenticated (it's the
// public ingress for third-party webhooks), which means it previously had
// no throttling of any kind — `checkIpRateLimit` existed but was never
// called anywhere in the codebase. Get the caller's IP from the headers
// Caddy sets (see Caddyfile: X-Real-IP / X-Forwarded-For) and fall back to
// a fixed key if neither is present, so at least a single bucket is still
// rate limited rather than bypassing the check entirely.
function getClientIp(req: NextRequest): string {
  return resolveClientIp(req.headers)
}

/**
 * Rebuild the externally visible URL used by signed providers. Caddy forwards
 * the original Host and X-Forwarded-Proto; preserve the exact path and query
 * because Twilio includes both in its request signature.
 */
function getExternalRequestUrl(req: NextRequest): string {
  const incoming = new URL(req.url)
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  const protocol = forwardedProto === 'https' || forwardedProto === 'http'
    ? forwardedProto
    : incoming.protocol.replace(':', '')
  const host = req.headers.get('host') || incoming.host
  return `${protocol}://${host}${incoming.pathname}${incoming.search}`
}


const MAX_WEBHOOK_BODY_BYTES = 2 * 1024 * 1024

async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  const contentLength = req.headers.get('content-length')
  if (contentLength) {
    const length = Number(contentLength)
    if (!Number.isFinite(length) || length > maxBytes) throw new Error('PAYLOAD_TOO_LARGE')
  }
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new Error('PAYLOAD_TOO_LARGE')
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder().decode(merged)
}
export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req)
    let rateLimit
    try {
      // Resolved address: the per-IP limit, unchanged. Unresolved: one bucket per webhook path
      // (not one for every provider's deliveries combined), under a ceiling across all paths.
      const webhookPath = new URL(req.url).pathname.replace(/^\/api\/webhooks\/?/, '').replace(/\/$/, '')
      const subject = rateLimitSubject(req.headers, webhookPath)
      rateLimit = await checkIpRateLimit(subject.key)
      if (rateLimit.allowed && subject.unresolved) {
        rateLimit = await checkRateLimit('rl:ip:unresolved-ceiling', UNRESOLVED_CLIENT_CEILING_PER_MIN * 4, 60000)
      }
    } catch (err) {
      logger.error({ err }, 'Webhook rate limiter unavailable')
      return NextResponse.json({ success: false, message: 'Webhook service temporarily unavailable' }, { status: 503 })
    }
    if (!rateLimit.allowed) {
      logger.warn({ ip }, 'Webhook ingress rate limit exceeded')
      const retryAfterSec = Math.max(1, Math.ceil((rateLimit.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        { success: false, message: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } },
      )
    }

    const url = new URL(req.url)
    // Stored webhook paths are single path segments without a leading slash.
    // Normalize the route path to match the create API's validated `path` value.
    const path = url.pathname.replace(/^\/api\/webhooks\/?/, '').replace(/\/$/, '')
    let body: string
    try {
      body = await readBodyWithLimit(req, MAX_WEBHOOK_BODY_BYTES)
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        return NextResponse.json({ success: false, message: 'Payload too large' }, { status: 413 })
      }
      throw err
    }

    const result = await handleIncomingWebhook(path, body, req.headers, getExternalRequestUrl(req), { waitForReply: true })

    if (result.reply) {
      return new NextResponse(result.reply.status === 204 || result.reply.status === 205 ? null : result.reply.body, { status: result.reply.status, headers: result.reply.headers })
    }

    return NextResponse.json(
      { success: result.success, message: result.message, executionId: result.executionId },
      { status: result.statusCode || 200 },
    )
  } catch (err) {
    logger.error({
      err,
      message: err instanceof Error ? err.message : 'Unknown error',
      path: new URL(req.url).pathname,
      method: 'POST',
    }, 'Webhook structured error')
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 },
    )
  }
}

/**
 * Mailchimp Marketing validates a callback URL with a GET before enabling
 * deliveries. This is a liveness handshake only: it never parses or executes
 * a workflow and is available only for an active Mailchimp endpoint.
 */
export async function GET(req: NextRequest) {
  try {
    const path = new URL(req.url).pathname.replace(/^\/api\/webhooks\/?/, '').replace(/\/$/, '')
    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.webhooks)
        .select('id, signature_type, integration_id')
        .eq('path', path)
        .eq('is_active', true),
    )
    if (error) {
      logger.error({ error, path }, 'Mailchimp webhook URL validation lookup failed')
      return NextResponse.json({ success: false }, { status: 503 })
    }
    const signatureType = String(data?.signature_type || data?.integration_id || '')
    if (data && signatureType === 'meta') return await metaSubscriptionHandshake(req, String(data.id))
    if (!data || signatureType !== 'mailchimp') return NextResponse.json({ success: false }, { status: 404 })
    return new NextResponse('OK', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  } catch (err) {
    logger.error({ err }, 'Mailchimp webhook URL validation failed')
    return NextResponse.json({ success: false }, { status: 500 })
  }
}

/**
 * Meta (WhatsApp Cloud / Instagram / Messenger) confirms a callback URL with
 * GET ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=.... The verify
 * token is derived from the endpoint's saved app secret and id (shown once when the endpoint is created); the challenge is echoed back as
 * plain text only when it matches. Nothing is parsed or executed.
 */
async function metaSubscriptionHandshake(req: NextRequest, webhookId: string): Promise<NextResponse> {
  const params = new URL(req.url).searchParams
  const challenge = params.get('hub.challenge')
  if (params.get('hub.mode') !== 'subscribe' || !challenge || challenge.length > 200) {
    return NextResponse.json({ success: false }, { status: 400 })
  }
  const { data } = await safeSingle(
    supabaseAdmin.from(TABLES.webhooks).select('secret, secret_encrypted').eq('id', webhookId),
  )
  let secret = ''
  try {
    if (data?.secret_encrypted) {
      const decrypted = await decryptCredentialAsync(String(data.secret_encrypted))
      secret = typeof decrypted.value === 'string' ? decrypted.value : ''
    } else if (data?.secret) {
      secret = String(data.secret)
    }
  } catch (err) {
    logger.error({ err, webhookId }, 'Meta webhook handshake could not read the endpoint secret')
    return NextResponse.json({ success: false }, { status: 500 })
  }
  if (!secret || !verifyMetaVerifyToken(metaEndpointVerifyToken(secret, webhookId), params.get('hub.verify_token'))) {
    return NextResponse.json({ success: false }, { status: 403 })
  }
  return new NextResponse(challenge, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
