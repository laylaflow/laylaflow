import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import logger from '@/lib/logger'
import { getClientIp } from '@/lib/client-ip'
import { checkIpRateLimit } from '@/services/rate-limiter'
import { readRawBodyWithLimit } from '@/services/http-utils'
import {
  answerMetaHandshake, checkMetaSignature, metaWebhookConfig, parseLeadgenNotices, wakeLeadTriggers,
} from '@/services/meta-leadgen-webhook'

/**
 * Facebook Lead Ads webhook (one URL for the whole Meta app).
 * GET  = Meta's subscription handshake (verify token).
 * POST = signed lead notifications (X-Hub-Signature-256 with the app secret).
 */
const MAX_BODY_BYTES = 256 * 1024

export async function GET(req: NextRequest) {
  const config = metaWebhookConfig()
  if (!config.configured) return NextResponse.json({ success: false, message: 'Facebook webhooks are not configured' }, { status: 503 })
  const challenge = answerMetaHandshake(new URL(req.url).searchParams, config.verifyToken)
  if (challenge === null) return NextResponse.json({ success: false, message: 'Verification failed' }, { status: 403 })
  return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
}

export async function POST(req: NextRequest) {
  const correlationId = req.headers.get('x-request-id')?.slice(0, 64) || crypto.randomUUID()
  const log = logger.child({ correlationId, route: 'meta-leads-webhook' })
  const config = metaWebhookConfig()
  if (!config.configured) return NextResponse.json({ success: false, message: 'Facebook webhooks are not configured' }, { status: 503 })
  try {
    const limit = await checkIpRateLimit(`meta-leads:${getClientIp(req.headers)}`)
    if (!limit.allowed) return NextResponse.json({ success: false, message: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '30' } })

    let raw: string
    try {
      raw = await readRawBodyWithLimit(req, MAX_BODY_BYTES)
    } catch {
      return NextResponse.json({ success: false, message: 'Payload too large' }, { status: 413 })
    }
    const signature = checkMetaSignature(config.appSecret, raw, req.headers.get('x-hub-signature-256'))
    if (!signature.ok) {
      log.warn({ reason: signature.reason }, 'Rejected Lead Ads webhook')
      return NextResponse.json({ success: false, message: 'Invalid signature' }, { status: 401 })
    }
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      return NextResponse.json({ success: false, message: 'Invalid JSON' }, { status: 400 })
    }
    const notices = parseLeadgenNotices(body)
    const woken = await wakeLeadTriggers(notices.map(notice => notice.formId))
    log.info({ notices: notices.length, triggersWoken: woken }, 'Lead Ads webhook accepted')
    return NextResponse.json({ success: true, received: notices.length, triggersWoken: woken })
  } catch (err) {
    log.error({ err }, 'Lead Ads webhook failed')
    // 5xx makes Meta retry; waking triggers and starting runs are both idempotent.
    return NextResponse.json({ success: false, message: 'Internal server error' }, { status: 500 })
  }
}
