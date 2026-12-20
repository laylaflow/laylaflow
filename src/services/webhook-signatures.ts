import crypto from 'node:crypto'
import { constantTimeEquals } from '@/lib/crypto'

const STRIPE_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000

function timingSafeHexEqual(candidate: string, expected: Buffer): boolean {
  if (!/^[a-f0-9]+$/i.test(candidate) || candidate.length % 2 !== 0) return false
  return constantTimeEquals(candidate, expected.toString('hex'))
}

/** Verify LaylaFlow's raw-body HMAC-SHA256 contract. */
export function verifyLaylaFlowHmac(secret: string, rawBody: string, signature: string | null): boolean {
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest()
  return timingSafeHexEqual(signature, expected)
}

/**
 * Verify LaylaFlow's timestamped HMAC-SHA256 contract.
 *
 * The sender signs `${timestamp}.${rawBody}` and sends the Unix-seconds
 * timestamp in `x-webhook-timestamp` and the hex digest in
 * `x-webhook-signature`. Because the timestamp is covered by the signature, a
 * captured request cannot be replayed after the tolerance window, and the
 * timestamp cannot be changed to extend it.
 */
export function verifyLaylaFlowTimestampedHmac(
  secret: string,
  rawBody: string,
  signature: string | null,
  timestampHeader: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) return false
  if (!timestampHeader || !/^\d{1,12}$/.test(timestampHeader.trim())) return false
  const timestamp = Number(timestampHeader.trim())
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return false
  if (Math.abs(nowMs - timestamp * 1000) > STRIPE_SIGNATURE_TOLERANCE_MS) return false
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest()
  return timingSafeHexEqual(signature, expected)
}

/** Verify Stripe's timestamped signature and allow multiple v1 signatures for rotation. */
export function verifyStripeWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signatureHeader) return false
  const parts = signatureHeader.split(',').map((part) => part.trim())
  const timestampText = parts.find((part) => part.startsWith('t='))?.slice(2)
  const timestamp = timestampText ? Number(timestampText) : Number.NaN
  const signatures = parts.filter((part) => part.startsWith('v1=')).map((part) => part.slice(3))
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || signatures.length === 0) return false
  if (Math.abs(nowMs - timestamp * 1000) > STRIPE_SIGNATURE_TOLERANCE_MS) return false

  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest()
  return signatures.some((candidate) => timingSafeHexEqual(candidate, expected))
}


/** Verify GitHub's X-Hub-Signature-256 header (sha256=<hex>). */
export function verifyGitHubWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false
  return timingSafeHexEqual(signatureHeader.slice('sha256='.length), crypto.createHmac('sha256', secret).update(rawBody).digest())
}

/**
 * Verify Meta's X-Hub-Signature-256 header (WhatsApp Cloud, Instagram, Messenger).
 * Meta signs the raw body with the app secret using the same scheme as GitHub.
 */
export function verifyMetaWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  return verifyGitHubWebhookSignature(secret, rawBody, signatureHeader)
}

/**
 * The verify token for one Meta endpoint's subscription handshake. It is derived from the app secret and
 * the endpoint id, so the app secret itself is never typed into Meta's "Verify token" field (Meta sends it
 * in the handshake URL, where server and proxy logs can record it) and one endpoint's token is useless on another.
 */
export function metaEndpointVerifyToken(secret: string, webhookId: string): string {
  return crypto.createHmac('sha256', secret).update(`laylaflow:meta-verify:${webhookId}`).digest('hex')
}

/** Constant-time check of the verify token Meta sends in its GET subscription handshake. */
export function verifyMetaVerifyToken(secret: string, token: string | null): boolean {
  if (!token || !secret || token.length > 512) return false
  return constantTimeEquals(token, secret)
}

/** Verify Telegram's X-Telegram-Bot-Api-Secret-Token shared secret header. */
export function verifyTelegramWebhookSecretToken(secret: string, header: string | null): boolean {
  if (!header || header.length > 256 || !/^[A-Za-z0-9_-]{1,256}$/.test(header)) return false
  return constantTimeEquals(header, secret)
}

/** Verify Shopify's X-Shopify-Hmac-Sha256 header (base64-encoded HMAC). */
export function verifyShopifyWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  if (!signatureHeader || signatureHeader.length > 512 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signatureHeader)) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest()
  return constantTimeEquals(signatureHeader, expected.toString('base64'))
}

/** Verify Calendly's Calendly-Webhook-Signature header (HMAC-SHA256, hex). */
export function verifyCalendlyWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null, nowMs = Date.now()): boolean {
  if (!signatureHeader) return false
  const parts = signatureHeader.split(',').map(p => p.trim())
  const timestampText = parts.find(p => p.startsWith('t='))?.slice(2)
  const signatures = parts.filter(p => p.startsWith('v1=')).map(p => p.slice(3))
  if (!timestampText || signatures.length === 0) return false
  const timestamp = Number(timestampText)
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return false
  if (Math.abs(nowMs - timestamp * 1000) > STRIPE_SIGNATURE_TOLERANCE_MS) return false
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest()
  return signatures.some(s => timingSafeHexEqual(s, expected))
}

/** Verify Typeform's Typeform-Signature header (sha256=<Base64 HMAC-SHA256>). */
export function verifyTypeformWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  if (!signatureHeader || signatureHeader.length > 128 || !signatureHeader.startsWith('sha256=')) return false
  const digest = signatureHeader.slice('sha256='.length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(digest)) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('base64')
  return constantTimeEquals(signatureHeader, 'sha256=' + expected)
}

/**
 * Verify Twilio's X-Twilio-Signature for x-www-form-urlencoded requests.
 * Twilio signs the exact request URL (including its query string), followed
 * by every form parameter sorted by case-sensitive key, as key + value.
 */
export function verifyTwilioWebhookSignature(
  authToken: string,
  url: string,
  formParams: URLSearchParams,
  signatureHeader: string | null,
): boolean {
  if (!signatureHeader || signatureHeader.length > 512) return false
  // Match Twilio's Node SDK: sort parameter names case-sensitively, then
  // deduplicate and sort repeated values before appending key/value pairs.
  const grouped = new Map<string, Set<string>>()
  for (const [key, value] of formParams.entries()) {
    const values = grouped.get(key) || new Set<string>()
    values.add(value)
    grouped.set(key, values)
  }
  const signed = url + Array.from(grouped.keys())
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
    .map((key) => key + Array.from(grouped.get(key) || []).sort().join(key))
    .join('')
  const expected = crypto.createHmac('sha1', authToken).update(signed).digest()
  return constantTimeEquals(signatureHeader, expected.toString('base64'))
}

/**
 * Twilio JSON webhooks include bodySHA256 in the exact request URL. Verify
 * that digest against the untouched body, then validate the URL signature.
 */
export function verifyTwilioWebhookSignatureWithBody(
  authToken: string,
  url: string,
  rawBody: string,
  signatureHeader: string | null,
): boolean {
  if (!signatureHeader || signatureHeader.length > 512) return false
  let parsedUrl: URL
  try { parsedUrl = new URL(url) } catch { return false }
  const suppliedHash = parsedUrl.searchParams.get('bodySHA256')
  if (!suppliedHash || !/^[a-f0-9]{64}$/i.test(suppliedHash)) return false
  const expectedHash = crypto.createHash('sha256').update(rawBody).digest('hex')
  if (!constantTimeEquals(suppliedHash.toLowerCase(), expectedHash)) return false
  const expectedSignature = crypto.createHmac('sha1', authToken).update(url).digest('base64')
  return constantTimeEquals(signatureHeader, expectedSignature)
}

/** Verify Razorpay's X-Razorpay-Signature header (HMAC-SHA256, hex). */
/**
 * Verify Paystack webhooks: x-paystack-signature is the hex HMAC-SHA512 of the raw body keyed with the
 * account's secret key. Hex comparison is constant time.
 */
export function verifyPaystackWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  if (!secret || !signatureHeader || !/^[a-f0-9]{128}$/i.test(signatureHeader)) return false
  const expected = crypto.createHmac('sha512', secret).update(rawBody).digest()
  return timingSafeHexEqual(signatureHeader, expected)
}

/**
 * Verify Flutterwave webhooks: the verif-hash header is the secret hash set in the Flutterwave dashboard,
 * sent back verbatim. Compared in constant time.
 */
export function verifyFlutterwaveWebhookSignature(secret: string, verifHashHeader: string | null): boolean {
  if (!secret || !verifHashHeader) return false
  const candidate = Buffer.from(verifHashHeader, 'utf8')
  const expected = Buffer.from(secret, 'utf8')
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected)
}

export function verifyRazorpayWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  if (!signatureHeader || !/^[a-f0-9]{64}$/i.test(signatureHeader)) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest()
  return timingSafeHexEqual(signatureHeader, expected)
}

/**
 * Verify BigCommerce HTTPS callbacks using the Standard Webhooks contract.
 * BigCommerce's client secret is the HMAC key; the Standard Webhooks SDK
 * base64-serializes this key for transport, then decodes it to these bytes.
 */
export function verifyBigCommerceWebhookSignature(
  secret: string,
  rawBody: string,
  messageId: string | null,
  timestampHeader: string | null,
  signatureHeader: string | null,
  nowMs = Date.now(),
): boolean {
  if (!messageId || messageId.length > 200 || /[.\r\n]/.test(messageId)) return false
  if (!timestampHeader || !/^\d{1,12}$/.test(timestampHeader)) return false
  const timestamp = Number(timestampHeader)
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return false
  if (Math.abs(nowMs - timestamp * 1000) > STRIPE_SIGNATURE_TOLERANCE_MS) return false
  if (!signatureHeader || signatureHeader.length > 2048) return false

  const expected = crypto.createHmac('sha256', secret).update(messageId + '.' + timestamp + '.' + rawBody).digest('base64')
  return signatureHeader.split(' ').some((versioned) => {
    const separator = versioned.indexOf(',')
    if (separator <= 0 || versioned.slice(0, separator) !== 'v1') return false
    const candidate = versioned.slice(separator + 1)
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(candidate)) return false
    return constantTimeEquals(candidate, expected)
  })
}

/**
 * Verify Mailchimp Marketing webhook signatures:
 * HMAC-SHA256(secret, `${unixTimestamp}.${rawBody}`), hex v1 signature.
 * The raw request body must be used before form decoding or JSON parsing.
 */
export function verifyMailchimpWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signatureHeader || signatureHeader.length > 512) return false
  const parts = signatureHeader.split(',').map((part) => part.trim())
  const timestampText = parts.find((part) => part.startsWith('t='))?.slice(2)
  const signatures = parts.filter((part) => part.startsWith('v1=')).map((part) => part.slice(3))
  if (!timestampText || signatures.length === 0 || !/^\d{1,12}$/.test(timestampText)) return false
  const timestamp = Number(timestampText)
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return false
  if (Math.abs(nowMs - timestamp * 1000) > STRIPE_SIGNATURE_TOLERANCE_MS) return false
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest()
  return signatures.some((candidate) => timingSafeHexEqual(candidate, expected))
}

/**
 * Verify Klaviyo system webhook signatures. Klaviyo signs the untouched body
 * followed by the exact Klaviyo-Timestamp header value using HMAC-SHA256/hex.
 */
export function verifyKlaviyoWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signatureHeader || signatureHeader.length > 512 || !timestampHeader || timestampHeader.length > 128) return false
  const timestampMs = Date.parse(timestampHeader)
  if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > STRIPE_SIGNATURE_TOLERANCE_MS) return false
  const expected = crypto.createHmac('sha256', secret).update(rawBody).update(timestampHeader).digest()
  return timingSafeHexEqual(signatureHeader, expected)
}

/** Verify Intercom's X-Hub-Signature header (sha1=<40 hex chars>). */
export function verifyIntercomWebhookSignature(secret: string, rawBody: string, signatureHeader: string | null): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha1=')) return false
  return timingSafeHexEqual(signatureHeader.slice('sha1='.length), crypto.createHmac('sha1', secret).update(rawBody).digest())
}

/**
 * Verify Webflow's timestamped X-Webflow-Signature contract:
 * HMAC-SHA256(secret, `${timestamp}:${rawBody}`), hexadecimal digest.
 * Webflow timestamps are Unix milliseconds and expire after five minutes.
 */
export function verifyWebflowWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  nowMs = Date.now(),
): boolean {
  if (!signatureHeader || !/^[a-f0-9]{64}$/i.test(signatureHeader)) return false
  if (!timestampHeader || !/^\d{13}$/.test(timestampHeader)) return false
  const timestamp = Number(timestampHeader)
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowMs - timestamp) > STRIPE_SIGNATURE_TOLERANCE_MS) return false
  const expected = crypto.createHmac('sha256', secret).update(`${timestampHeader}:${rawBody}`).digest()
  return timingSafeHexEqual(signatureHeader, expected)
}

/**
 * Sign an outbound event delivery for native webhook subscriptions.
 *
 * The sender signs `${timestamp}.${rawBody}` — the exact contract that
 * verifyLaylaFlowTimestampedHmac expects — so a subscriber can verify
 * LaylaFlow event deliveries with the same helper LaylaFlow ships for
 * verifying inbound webhooks. The hex digest goes in `x-webhook-signature`
 * and the Unix-seconds timestamp in `x-webhook-timestamp`.
 */
export function signLaylaFlowEventDelivery(secret: string, timestampSeconds: number, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`).digest('hex')
}
