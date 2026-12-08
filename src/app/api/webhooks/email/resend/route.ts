import { NextRequest, NextResponse } from 'next/server'
import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { handleIncomingWebhook } from '@/services/webhook-handler'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { deliverEmailToOffice } from '@/services/virtual-office/office-email'
import { listReceivedAttachments, saveAttachmentsAsFiles } from '@/services/email-attachments'
import { buildEmailPayload, parseReceivedNotice, parseRecipient, tagMatches, verifySvixSignature } from '@/services/inbound-email'
import { readBoundedJson, readRawBodyWithLimit, RequestBodyTooLargeError } from '@/services/http-utils'
import { checkIpRateLimit, checkRateLimit } from '@/services/rate-limiter'
import { rateLimitSubject, UNRESOLVED_CLIENT_CEILING_PER_MIN } from '@/lib/rate-limit-subject'

// POST /api/webhooks/email/resend — Resend's `email.received` notice for the inbound domain.
// Public by design; every delivery is verified with the Svix signature before anything is read.
const MAX_BODY_BYTES = 256 * 1024

async function fetchReceivedEmail(emailId: string, apiKey: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Resend returned ${response.status}`)
  return await readBoundedJson<Record<string, unknown>>(response, 2 * 1024 * 1024)
}

export async function POST(req: NextRequest) {
  let rate
  try {
    const subject = rateLimitSubject(req.headers, 'email/resend')
    rate = await checkIpRateLimit(subject.key)
    if (rate.allowed && subject.unresolved) {
      rate = await checkRateLimit('rl:ip:unresolved-ceiling', UNRESOLVED_CLIENT_CEILING_PER_MIN * 4, 60_000)
    }
  } catch (error) {
    logger.error({ error }, 'Inbound email rate limiter unavailable')
    return NextResponse.json({ success: false, error: 'Inbound email service temporarily unavailable' }, { status: 503 })
  }
  if (!rate.allowed) {
    return NextResponse.json({ success: false, error: 'Too many requests' }, {
      status: 429,
      headers: { 'Retry-After': String(Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000))) },
    })
  }

  const signingSecret = process.env.RESEND_INBOUND_WEBHOOK_SECRET
  const domain = process.env.EMAIL_INBOUND_DOMAIN
  const addressSecret = process.env.EMAIL_INBOUND_SECRET
  const apiKey = process.env.RESEND_API_KEY
  if (!signingSecret || !domain || !addressSecret || !apiKey) {
    return NextResponse.json({ success: false, error: 'Inbound email is not configured' }, { status: 503 })
  }
  let body: string
  try {
    body = await readRawBodyWithLimit(req, MAX_BODY_BYTES)
  } catch (error) {
    const tooLarge = error instanceof RequestBodyTooLargeError
    return NextResponse.json({ success: false, error: tooLarge ? 'Payload too large' : 'Invalid request body' }, { status: tooLarge ? 413 : 400 })
  }

  const valid = verifySvixSignature(signingSecret, {
    id: req.headers.get('svix-id'), timestamp: req.headers.get('svix-timestamp'), signature: req.headers.get('svix-signature'),
  }, body)
  if (!valid) return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 })

  const notice = parseReceivedNotice(body)
  if (!notice) return NextResponse.json({ success: true, message: 'Ignored' }, { status: 200 })

  const targets = new Map<string, string>()
  for (const recipient of notice.to) {
    const parsed = parseRecipient(recipient, domain)
    if (parsed) targets.set(parsed.path, parsed.tag)
  }
  if (targets.size === 0) return NextResponse.json({ success: true, message: 'No workflow address in the recipients' }, { status: 200 })

  let full: Record<string, unknown> | null
  try {
    full = await fetchReceivedEmail(notice.emailId, apiKey)
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, 'Could not fetch the received email; asking Resend to retry')
    return NextResponse.json({ success: false, error: 'Could not fetch the email' }, { status: 503 })
  }
  const basePayload = buildEmailPayload(notice, full)
  // Attachment links last an hour, so look them up once now and save them per receiving workflow below.
  let attachmentCandidates: Awaited<ReturnType<typeof listReceivedAttachments>>['keep'] = []
  if (Array.isArray(basePayload.attachments) && basePayload.attachments.length > 0) {
    try { attachmentCandidates = (await listReceivedAttachments(notice.emailId, apiKey)).keep } catch (error) {
      logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Could not list email attachments; running without the files')
    }
  }
  const payload = JSON.stringify(basePayload)

  let retry = false
  const results: Array<{ path: string; status: number }> = []
  for (const [path, tag] of targets) {
    if (path === 'office') {
      const response = await deliverEmailToOffice(tag, JSON.parse(payload) as Record<string, unknown>, addressSecret)
      if (response) {
        results.push({ path, status: response.status })
        if (response.status >= 500) retry = true
        continue
      }
    }
    const { data: webhook } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('id, project_id, signature_type, integration_id, secret, secret_encrypted, is_active')
      .eq('path', path)
      .eq('is_active', true)
      .maybeSingle()
    const row = webhook as Record<string, unknown> | null
    // Same answer for "no such address" and "wrong tag", so addresses cannot be probed.
    if (!row || !tagMatches(addressSecret, String(row.id), tag)) { results.push({ path, status: 404 }); continue }
    if (String(row.signature_type || row.integration_id || 'hmac_sha256') !== 'hmac_sha256') { results.push({ path, status: 409 }); continue }
    let secret: string | null = null
    try {
      if (row.secret_encrypted) {
        const decrypted = await decryptCredentialAsync(String(row.secret_encrypted))
        secret = typeof decrypted.value === 'string' ? decrypted.value : null
      } else if (row.secret) secret = String(row.secret)
    } catch {
      secret = null
    }
    if (!secret) { results.push({ path, status: 500 }); continue }
    let deliveryPayload = payload
    if (attachmentCandidates.length > 0 && row.project_id) {
      const { data: project } = await supabaseAdmin.from(TABLES.projects).select('org_id').eq('id', String(row.project_id)).single()
      if (project?.org_id) {
        const files = await saveAttachmentsAsFiles({ orgId: String(project.org_id), projectId: String(row.project_id), candidates: attachmentCandidates })
        if (files.length > 0) deliveryPayload = JSON.stringify({ ...basePayload, files })
      }
    }
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${deliveryPayload}`).digest('hex')
    const result = await handleIncomingWebhook(path, deliveryPayload, new Headers({
      'content-type': 'application/json', 'x-webhook-signature': signature, 'x-webhook-timestamp': timestamp,
    }))
    results.push({ path, status: result.statusCode ?? (result.success ? 200 : 500) })
    if ((result.statusCode ?? 200) >= 500) retry = true
  }
  return NextResponse.json({ success: !retry, results }, { status: retry ? 503 : 200 })
}
