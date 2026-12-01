import { NextRequest, NextResponse } from 'next/server'
import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { handleIncomingWebhook } from '@/services/webhook-handler'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { deliverEmailToOffice } from '@/services/virtual-office/office-email'
import { buildEmailPayload, parseReceivedNotice, parseRecipient, tagMatches, verifySvixSignature } from '@/services/inbound-email'

// POST /api/webhooks/email/resend — Resend's `email.received` notice for the inbound domain.
// Public by design; every delivery is verified with the Svix signature before anything is read.
const MAX_BODY_BYTES = 256 * 1024

async function fetchReceivedEmail(emailId: string, apiKey: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Resend returned ${response.status}`)
  return (await response.json()) as Record<string, unknown>
}

export async function POST(req: NextRequest) {
  const signingSecret = process.env.RESEND_INBOUND_WEBHOOK_SECRET
  const domain = process.env.EMAIL_INBOUND_DOMAIN
  const addressSecret = process.env.EMAIL_INBOUND_SECRET
  const apiKey = process.env.RESEND_API_KEY
  if (!signingSecret || !domain || !addressSecret || !apiKey) {
    return NextResponse.json({ success: false, error: 'Inbound email is not configured' }, { status: 503 })
  }
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared > MAX_BODY_BYTES) return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })
  const body = await req.text()
  if (body.length > MAX_BODY_BYTES) return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })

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
  const payload = JSON.stringify(buildEmailPayload(notice, full))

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
      .select('id, signature_type, integration_id, secret, secret_encrypted, is_active')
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
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')
    const result = await handleIncomingWebhook(path, payload, new Headers({
      'content-type': 'application/json', 'x-webhook-signature': signature, 'x-webhook-timestamp': timestamp,
    }))
    results.push({ path, status: result.statusCode ?? (result.success ? 200 : 500) })
    if ((result.statusCode ?? 200) >= 500) retry = true
  }
  return NextResponse.json({ success: !retry, results }, { status: retry ? 503 : 200 })
}
