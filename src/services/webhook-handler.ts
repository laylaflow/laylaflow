import { checkPlanLimitForProject } from '@/lib/plan-limits'
import { checkPayload, readTriggerSchema } from '@/lib/trigger-schema'
import crypto from 'crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { startExecution, ExecutionDisabledError, IdempotencyConflictError } from './execution-engine'
import { enqueue } from './queue-manager'
import { safeSingle } from '@/lib/safe-single'
import { validateTriggerData } from './execution-validator'
import { decryptCredentialAsync, encryptCredential } from './credential-vault'
import { verifyLaylaFlowHmac, verifyLaylaFlowTimestampedHmac, verifyGitHubWebhookSignature, verifyMetaWebhookSignature, verifyShopifyWebhookSignature, verifyStripeWebhookSignature, verifyPaystackWebhookSignature, verifyFlutterwaveWebhookSignature, verifyTelegramWebhookSecretToken, verifyCalendlyWebhookSignature, verifyTypeformWebhookSignature, verifyTwilioWebhookSignature, verifyTwilioWebhookSignatureWithBody, verifyRazorpayWebhookSignature, verifyBigCommerceWebhookSignature, verifyMailchimpWebhookSignature, verifyKlaviyoWebhookSignature, verifyIntercomWebhookSignature, verifyWebflowWebhookSignature } from './webhook-signatures'
import { resolveWebhookEventType, resolveMetaDeliveryKey, resolveMetaEventTypes, filterMetaWebhookPayload } from './webhook-event-type'
import { paymentDeliveryKey } from './payment-trigger-event'
import { encodeSensitiveField } from './data-encryption'
import { captureWebhookSnapshot } from './webhook-capture'
import { normalizeMetaSocialEvents } from './social-event-normalizer'
import { dispatchJarvisCommand, JarvisDispatchError } from './jarvis-command-dispatch'
import { verifyPayPalWebhookDelivery } from './paypal-webhook-verification'
import { discardWebhookReply, readResponseMode, replyHeaders, waitForWebhookReply, type WebhookReply } from './webhook-response'

function parseUrlEncodedWebhookBody(rawBody: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const params = new URLSearchParams(rawBody)
  for (const [key, value] of params.entries()) {
    const segments = key.match(/[^\[\]]+/g)
    if (!segments?.length || segments.some((segment) => ['__proto__', 'prototype', 'constructor'].includes(segment))) {
      throw new Error('Invalid form field path')
    }
    let cursor = result
    for (const segment of segments.slice(0, -1)) {
      const current = cursor[segment]
      if (current === undefined) cursor[segment] = {}
      else if (typeof current !== 'object' || current === null || Array.isArray(current)) throw new Error('Conflicting form field path')
      cursor = cursor[segment] as Record<string, unknown>
    }
    const leaf = segments[segments.length - 1]
    const existing = cursor[leaf]
    if (existing === undefined) cursor[leaf] = value
    else if (Array.isArray(existing)) existing.push(value)
    else cursor[leaf] = [existing, value]
  }
  return result
}

interface WebhookResult {
  success: boolean
  message: string
  executionId?: string
  statusCode?: number
  /** Set when a Respond to Webhook step answered: the route sends this instead of the JSON acknowledgement. */
  reply?: { status: number; headers: Record<string, string>; body: string }
}

export function generateWebhookSecret(): string {
  return crypto.randomBytes(32).toString('hex')
}

async function lookupWebhookEndpoint(path: string) {
  const { data, error } = await safeSingle(
    supabaseAdmin
      .from(TABLES.webhooks)
      .select('id, project_id, workflow_id, is_active, secret, secret_encrypted, integration_id, signature_type, event_types, paypal_webhook_id, paypal_credential_id, paypal_sandbox')
      .eq('path', path)
      .eq('is_active', true),
  )
  return { data: data as Record<string, unknown> | null, error }
}

/**
 * Verify and process an inbound LaylaFlow webhook delivery.
 *
 * Replay protection: the timestamped HMAC contract (sender includes
 * `x-webhook-timestamp` and signs `{timestamp}.{body}`) is REQUIRED by default.
 * Legacy body-only signatures are accepted only when WEBHOOK_REQUIRE_TIMESTAMP
 * is explicitly set to 'false' (opt-out for unmigrated senders) — the opt-out
 * is logged as a warning on every such delivery, because a legacy signature has
 * no expiry and a captured request can be replayed indefinitely.
 */
export async function handleIncomingWebhook(
  path: string,
  body: string,
  headers: Headers,
  requestUrl?: string,
  options?: { waitForReply?: boolean },
): Promise<WebhookResult> {
  try {
    const { data: webhook, error: lookupError } = await lookupWebhookEndpoint(path)
    if (lookupError) {
      logger.error({ lookupError }, 'Failed to look up inbound webhook endpoint')
      return { success: false, message: 'Webhook endpoint lookup temporarily unavailable', statusCode: 503 }
    }
    if (!webhook) {
      return { success: false, message: 'Webhook endpoint not found', statusCode: 404 }
    }

    const signatureType = String(webhook.signature_type || webhook.integration_id || 'hmac_sha256')
    // PayPal uses a provider-issued webhook ID and OAuth app credential, not a shared signing secret.
    // Other endpoint types continue to require their existing encrypted signing secret.
    let secret: string | null = null
    if (webhook.secret_encrypted) {
      try {
        const decrypted = await decryptCredentialAsync(String(webhook.secret_encrypted))
        secret = typeof decrypted.value === 'string' ? decrypted.value : null
      } catch (err) {
        logger.error({ err, webhookId: webhook.id }, 'Failed to decrypt webhook secret')
        return { success: false, message: 'Webhook misconfigured', statusCode: 500 }
      }
    } else if (webhook.secret) {
      secret = String(webhook.secret)
    }
    if (!secret && signatureType !== 'paypal') {
      logger.error({ webhookId: webhook.id }, 'Webhook has no secret configured — rejecting')
      return { success: false, message: 'Webhook misconfigured: no signing secret', statusCode: 500 }
    }
    // The guard above guarantees a non-empty secret for every shared-secret provider.
    // Keep the PayPal OAuth verification path independent of shared signing secrets.
    const signingSecret = secret ?? ''
    let isValid = false
    let verifiedSignature: string | null = null
    let providerDeliveryId: string | null = null

    if (signatureType === 'paypal') {
      const webhookId = typeof webhook.paypal_webhook_id === 'string' ? webhook.paypal_webhook_id : ''
      const credentialId = typeof webhook.paypal_credential_id === 'string' ? webhook.paypal_credential_id : ''
      if (!webhookId || !credentialId) {
        logger.error({ webhookId: webhook.id }, 'PayPal webhook verification metadata is missing')
        return { success: false, message: 'PayPal webhook is misconfigured', statusCode: 500 }
      }
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('integration_id, encrypted_data')
          .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
      )
      if (credentialError || credential?.integration_id !== 'paypal' || typeof credential.encrypted_data !== 'string') {
        logger.error({ credentialError, webhookId: webhook.id }, 'PayPal verification credential is unavailable')
        return { success: false, message: 'PayPal verification temporarily unavailable', statusCode: 503 }
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        isValid = await verifyPayPalWebhookDelivery({ body, headers, webhookId, credentialData: { ...credentialData, sandbox: webhook.paypal_sandbox === true } })
      } catch (error) {
        logger.error({ error, webhookId: webhook.id }, 'PayPal remote signature verification failed')
        return { success: false, message: 'PayPal signature verification temporarily unavailable', statusCode: 503 }
      }
      if (!isValid) return { success: false, message: 'Invalid or expired PayPal webhook signature', statusCode: 401 }
    } else if (signatureType === 'stripe') {
      const stripeHeader = headers.get('stripe-signature')
      if (!stripeHeader) {
        return { success: false, message: 'Missing Stripe signature header', statusCode: 401 }
      }
      isValid = verifyStripeWebhookSignature(signingSecret, body, stripeHeader)
      if (!isValid) {
        return { success: false, message: 'Invalid or expired Stripe signature', statusCode: 401 }
      }
    } else if (signatureType === 'paystack') {
      const paystackHeader = headers.get('x-paystack-signature')
      if (!paystackHeader) {
        return { success: false, message: 'Missing Paystack signature header', statusCode: 401 }
      }
      isValid = verifyPaystackWebhookSignature(signingSecret, body, paystackHeader)
      if (!isValid) {
        return { success: false, message: 'Invalid Paystack signature', statusCode: 401 }
      }
    } else if (signatureType === 'flutterwave') {
      const verifHash = headers.get('verif-hash')
      if (!verifHash) {
        return { success: false, message: 'Missing Flutterwave verif-hash header', statusCode: 401 }
      }
      isValid = verifyFlutterwaveWebhookSignature(signingSecret, verifHash)
      if (!isValid) {
        return { success: false, message: 'Invalid Flutterwave verif-hash', statusCode: 401 }
      }
    } else if (signatureType === 'hmac_sha256') {
      const signature = headers.get('x-webhook-signature')
      if (!signature) {
        return { success: false, message: 'Missing signature header (x-webhook-signature)', statusCode: 401 }
      }
      const timestampHeader = headers.get('x-webhook-timestamp')
      if (timestampHeader) {
        // Replay-protected contract: the timestamp is part of the signed data.
        isValid = verifyLaylaFlowTimestampedHmac(signingSecret, body, signature, timestampHeader)
        verifiedSignature = isValid ? signature.toLowerCase() : null
        if (!isValid) return { success: false, message: 'Invalid or expired signature', statusCode: 401 }
      } else if (process.env.WEBHOOK_REQUIRE_TIMESTAMP === 'false') {
        // Explicit opt-out for senders that have not migrated to the timestamped
        // contract. A legacy body-only signature has no expiry, so a captured request
        // can be replayed — warn on every accepted delivery so the opt-out stays visible.
        logger.warn({ webhookId: webhook.id }, 'Webhook accepted a legacy body-only signature because WEBHOOK_REQUIRE_TIMESTAMP=false; migrate the sender to sign {timestamp}.{body} with the x-webhook-timestamp header')
        isValid = verifyLaylaFlowHmac(signingSecret, body, signature)
        verifiedSignature = isValid ? signature.toLowerCase() : null
      } else {
        // Default: legacy body-only signatures are rejected. Senders must include
        // x-webhook-timestamp and sign {timestamp}.{body} (see .env.example).
        return { success: false, message: 'Missing timestamp header (x-webhook-timestamp)', statusCode: 401 }
      }
    } else if (signatureType === 'github') {
      const githubSignature = headers.get('x-hub-signature-256')
      if (!githubSignature) return { success: false, message: 'Missing GitHub signature header (x-hub-signature-256)', statusCode: 401 }
      isValid = verifyGitHubWebhookSignature(signingSecret, body, githubSignature)
      verifiedSignature = isValid ? githubSignature.toLowerCase() : null
    } else if (signatureType === 'meta') {
      const metaSignature = headers.get('x-hub-signature-256')
      if (!metaSignature) return { success: false, message: 'Missing Meta signature header (x-hub-signature-256)', statusCode: 401 }
      isValid = verifyMetaWebhookSignature(signingSecret, body, metaSignature)
      verifiedSignature = isValid ? metaSignature.toLowerCase() : null
    } else if (signatureType === 'shopify') {
      const shopifySignature = headers.get('x-shopify-hmac-sha256')
      if (!shopifySignature) return { success: false, message: 'Missing Shopify signature header (x-shopify-hmac-sha256)', statusCode: 401 }
      isValid = verifyShopifyWebhookSignature(signingSecret, body, shopifySignature)
      verifiedSignature = isValid ? shopifySignature : null
    } else if (signatureType === 'telegram') {
      const telegramSecretHeader = headers.get('x-telegram-bot-api-secret-token')
      if (!telegramSecretHeader) return { success: false, message: 'Missing Telegram secret-token header (x-telegram-bot-api-secret-token)', statusCode: 401 }
      isValid = verifyTelegramWebhookSecretToken(signingSecret, telegramSecretHeader)
    } else if (signatureType === 'calendly') {
      const calendlySig = headers.get('calendly-webhook-signature')
      if (!calendlySig) return { success: false, message: 'Missing Calendly signature header', statusCode: 401 }
      isValid = verifyCalendlyWebhookSignature(signingSecret, body, calendlySig)
      verifiedSignature = isValid ? calendlySig.toLowerCase() : null
    } else if (signatureType === 'typeform') {
      const typeformSig = headers.get('typeform-signature')
      if (!typeformSig) return { success: false, message: 'Missing Typeform signature header', statusCode: 401 }
      isValid = verifyTypeformWebhookSignature(signingSecret, body, typeformSig)
      verifiedSignature = isValid ? typeformSig : null
    } else if (signatureType === 'twilio') {
      const twilioSig = headers.get('x-twilio-signature')
      if (!twilioSig) return { success: false, message: 'Missing Twilio signature header (x-twilio-signature)', statusCode: 401 }
      if (!requestUrl) return { success: false, message: 'Twilio request URL is unavailable for signature verification', statusCode: 401 }
      const contentType = (headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
      if (contentType === 'application/x-www-form-urlencoded') {
        isValid = verifyTwilioWebhookSignature(signingSecret, requestUrl, new URLSearchParams(body), twilioSig)
        verifiedSignature = isValid ? twilioSig : null
      } else if (contentType === 'application/json') {
        isValid = verifyTwilioWebhookSignatureWithBody(signingSecret, requestUrl, body, twilioSig)
        verifiedSignature = isValid ? twilioSig : null
      } else {
        return { success: false, message: 'Unsupported Twilio webhook content type', statusCode: 415 }
      }
    } else if (signatureType === 'razorpay') {
      const razorpaySig = headers.get('x-razorpay-signature')
      if (!razorpaySig) return { success: false, message: 'Missing Razorpay signature header', statusCode: 401 }
      isValid = verifyRazorpayWebhookSignature(signingSecret, body, razorpaySig)
      // Razorpay's event-id header is not covered by the body HMAC. Keep the
      // verified body signature as the retry identity so changing that header
      // cannot bypass deduplication.
      verifiedSignature = isValid ? razorpaySig.toLowerCase() : null
    } else if (signatureType === 'bigcommerce') {
      const bcId = headers.get('webhook-id')
      const bcTimestamp = headers.get('webhook-timestamp')
      const bcSig = headers.get('webhook-signature')
      if (!bcId || !bcTimestamp || !bcSig) {
        return { success: false, message: 'Missing BigCommerce Standard Webhooks headers', statusCode: 401 }
      }
      isValid = verifyBigCommerceWebhookSignature(signingSecret, body, bcId, bcTimestamp, bcSig)
      verifiedSignature = isValid ? bcSig : null
      providerDeliveryId = isValid ? bcId : null
    } else if (signatureType === 'mailchimp') {
      const mcSig = headers.get('x-mailchimp-signature')
      if (!mcSig) return { success: false, message: 'Missing Mailchimp signature header', statusCode: 401 }
      isValid = verifyMailchimpWebhookSignature(signingSecret, body, mcSig)
      verifiedSignature = isValid ? mcSig.toLowerCase() : null
    } else if (signatureType === 'klaviyo') {
      const klaviyoSig = headers.get('klaviyo-signature')
      const klaviyoTimestamp = headers.get('klaviyo-timestamp')
      if (!klaviyoSig || !klaviyoTimestamp) return { success: false, message: 'Missing Klaviyo signature or timestamp header', statusCode: 401 }
      isValid = verifyKlaviyoWebhookSignature(signingSecret, body, klaviyoSig, klaviyoTimestamp)
      verifiedSignature = isValid ? klaviyoSig.toLowerCase() : null
    } else if (signatureType === 'intercom') {
      const intercomSig = headers.get('x-hub-signature')
      if (!intercomSig) return { success: false, message: 'Missing Intercom signature header (x-hub-signature)', statusCode: 401 }
      isValid = verifyIntercomWebhookSignature(signingSecret, body, intercomSig)
      verifiedSignature = isValid ? intercomSig.toLowerCase() : null
    } else if (signatureType === 'webflow') {
      const webflowSig = headers.get('x-webflow-signature')
      const webflowTimestamp = headers.get('x-webflow-timestamp')
      if (!webflowSig || !webflowTimestamp) return { success: false, message: 'Missing Webflow signature or timestamp header', statusCode: 401 }
      isValid = verifyWebflowWebhookSignature(signingSecret, body, webflowSig, webflowTimestamp)
      verifiedSignature = isValid ? webflowSig.toLowerCase() : null
    } else {
      logger.error({ webhookId: webhook.id, signatureType }, 'Unsupported webhook signature type')
      return { success: false, message: 'Webhook misconfigured', statusCode: 500 }
    }

    if (!isValid) {
      return { success: false, message: 'Invalid signature', statusCode: 401 }
    }

    if (secret && webhook.secret && !webhook.secret_encrypted) {
      try {
        await supabaseAdmin.from(TABLES.webhooks).update({
          secret: null,
          secret_encrypted: encryptCredential({ value: secret }),
        }).eq('id', String(webhook.id))
      } catch (err) {
        logger.error({ err, webhookId: webhook.id }, 'Failed to migrate legacy webhook secret')
      }
    }

    let parsedBody: unknown
    try {
      const contentType = (headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
      if ((signatureType === 'twilio' || signatureType === 'mailchimp') && contentType === 'application/x-www-form-urlencoded') {
        if (signatureType === 'mailchimp') {
          parsedBody = parseUrlEncodedWebhookBody(body)
        } else {
          const form = new URLSearchParams(body)
          const normalized: Record<string, string> = {}
          for (const [key, value] of form.entries()) {
            normalized[key] = Object.prototype.hasOwnProperty.call(normalized, key)
              ? `${normalized[key]},${value}`
              : value
          }
          parsedBody = normalized
        }
      } else {
        parsedBody = JSON.parse(body)
      }
    } catch {
      return { success: false, message: 'Invalid webhook payload', statusCode: 400 }
    }

    // Provider event allowlists are applied only after signature verification.
    // Stripe event IDs also serve as stable delivery keys when callers do not
    // provide the generic idempotency headers.
    const eventTypes = Array.isArray(webhook.event_types)
      ? webhook.event_types.filter((value): value is string => typeof value === 'string')
      : []
    let payloadRecord = typeof parsedBody === 'object' && parsedBody !== null && !Array.isArray(parsedBody)
      ? parsedBody as Record<string, unknown>
      : null
    // Klaviyo signs the body, while its webhook-id header must independently
    // match the ID inside the signed meta object. Each request can batch up to
    // 1,000 events from multiple topics, so apply the configured allowlist per
    // event rather than rejecting a mixed-topic batch as one unknown event.
    const filtersEvents = eventTypes.length > 0 && !eventTypes.includes('*')
    if (signatureType === 'klaviyo') {
      if (!payloadRecord) return { success: false, message: 'Invalid Klaviyo webhook payload', statusCode: 400 }
      const headerWebhookId = headers.get('klaviyo-webhook-id')?.trim()
      const meta = payloadRecord?.meta && typeof payloadRecord.meta === 'object' && !Array.isArray(payloadRecord.meta)
        ? payloadRecord.meta as Record<string, unknown>
        : null
      const bodyWebhookId = typeof meta?.klaviyo_webhook_id === 'string' ? meta.klaviyo_webhook_id.trim() : ''
      if (!headerWebhookId || !bodyWebhookId || headerWebhookId !== bodyWebhookId) {
        return { success: false, message: 'Klaviyo webhook ID does not match signed payload metadata', statusCode: 401 }
      }
      const batch = payloadRecord?.data
      if (!Array.isArray(batch) || batch.length === 0) {
        return { success: false, message: 'Invalid Klaviyo webhook batch', statusCode: 400 }
      }
      if (filtersEvents) {
        const matching = batch.filter((item) =>
          item && typeof item === 'object' && !Array.isArray(item)
          && typeof (item as Record<string, unknown>).topic === 'string'
          && eventTypes.includes(String((item as Record<string, unknown>).topic)),
        )
        if (matching.length === 0) {
          return { success: true, message: 'Provider event ignored by configured event filter', statusCode: 202 }
        }
        parsedBody = { ...payloadRecord, data: matching }
        payloadRecord = parsedBody as Record<string, unknown>
      }
    }
    if (signatureType === 'paypal') {
      const paypalPayload = payloadRecord
      const paypalEventId = typeof paypalPayload?.id === 'string' ? paypalPayload.id.trim() : ''
      const paypalEventType = typeof paypalPayload?.event_type === 'string' ? paypalPayload.event_type.trim() : ''
      if (!paypalPayload || !paypalEventId || paypalEventId.length > 200 || /[\u0000-\u001f\u007f]/.test(paypalEventId)
        || !paypalEventType || paypalEventType.length > 200 || /[\u0000-\u001f\u007f]/.test(paypalEventType)) {
        return { success: false, message: 'Invalid PayPal event envelope', statusCode: 400 }
      }
    }
    const eventType = resolveWebhookEventType(signatureType, parsedBody, headers)
    const actualEventTypes = signatureType === 'meta'
      ? resolveMetaEventTypes(parsedBody)
      : eventType ? [eventType] : []
    // GitHub's X-GitHub-Event and Shopify's X-Shopify-Topic are transport
    // headers, not part of the provider's body HMAC. Never use either as a
    // local authorization/filter boundary. Klaviyo's topic allowlist is
    // applied against signed per-event topics above. Meta batches can contain
    // multiple entry/change types, so accept a delivery when any configured
    // type is present and remove the other types before workflow execution.
    const locallyAuthenticatedEventType = signatureType !== 'github' && signatureType !== 'shopify' && signatureType !== 'klaviyo'
    const eventMatches = signatureType === 'meta'
      ? actualEventTypes.some(type => eventTypes.includes(type))
      : Boolean(eventType && eventTypes.includes(eventType))
    if (filtersEvents && locallyAuthenticatedEventType && !eventMatches) {
      return { success: true, message: 'Provider event ignored by configured event filter', statusCode: 202 }
    }

    // Preserve the signed Meta envelope, but apply the configured allowlist to
    // its batched entries and expose a normalized, secret-free event array.
    const metaFilteredBody = signatureType === 'meta'
      ? filterMetaWebhookPayload(parsedBody, eventTypes)
      : parsedBody
    const enrichedBody = signatureType === 'meta' && payloadRecord && metaFilteredBody && typeof metaFilteredBody === 'object' && !Array.isArray(metaFilteredBody)
      ? { ...(metaFilteredBody as Record<string, unknown>), socialEvents: normalizeMetaSocialEvents(metaFilteredBody) }
      : parsedBody

    // C6: Validate webhook payload before enqueueing
    const { sanitized: safeBody, errors: valErrors } = validateTriggerData(enrichedBody)
    if (valErrors.length > 0) {
      logger.warn({ webhookId: webhook.id, errors: valErrors }, 'Invalid payload from webhook')
      return { success: false, message: 'Webhook payload exceeds validation limits', statusCode: 413 }
    }

    const workflowId = webhook.workflow_id as string
    const projectId = webhook.project_id as string

    const { data: workflow, error: workflowError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.workflows)
        .select('id, project_id, is_active, definition, published_definition, published_version, published_by')
        .eq('id', workflowId)
        .eq('project_id', projectId),
    )
    if (workflowError) {
      logger.error({ workflowError, webhookId: webhook.id, workflowId }, 'Failed to look up webhook workflow')
      return { success: false, message: 'Webhook workflow lookup temporarily unavailable', statusCode: 503 }
    }
    if (!workflow) {
      return { success: false, message: 'Webhook workflow not found', statusCode: 404 }
    }
    if (!workflow.is_active) {
      return { success: false, message: 'Webhook workflow is inactive', statusCode: 409 }
    }
    // Production serves the published snapshot (validated when it was
    // promoted), so only activity gates the delivery — a draft edit that
    // fails validation can never silence a live webhook.
    const serveDefinition = (workflow.published_definition ?? workflow.definition) as import('@/lib/types').WorkflowDefinition
    const serveVersion = Number(workflow.published_version ?? (workflow.version || 1))

    // Meta signature verification and event normalization have completed above.
    // Only endpoints attached to a published workflow containing a Jarvis
    // trigger enter this command path; all other Meta workflows remain unchanged.
    const hasJarvisTrigger = Array.isArray(serveDefinition?.nodes)
      && serveDefinition.nodes.some((node) => node.type === 'jarvis_trigger')
    if (signatureType === 'meta' && hasJarvisTrigger) {
      const bodyRecord = safeBody && typeof safeBody === 'object' && !Array.isArray(safeBody)
        ? safeBody as Record<string, unknown>
        : {}
      const socialEvents = Array.isArray(bodyRecord.socialEvents) ? bodyRecord.socialEvents : []
      const inboundMessages = socialEvents.filter((event): event is Record<string, unknown> => {
        if (!event || typeof event !== 'object' || Array.isArray(event)) return false
        const value = event as Record<string, unknown>
        const rawSender = typeof value.senderId === 'string' ? value.senderId.replace(/^\+/, '') : ''
        return value.platform === 'whatsapp' && value.kind === 'message' && value.direction === 'inbound'
          && typeof value.id === 'string' && value.id.length > 0
          && /^[1-9]\d{7,14}$/.test(rawSender)
          && typeof value.recipientId === 'string' && /^\d{5,30}$/.test(value.recipientId)
          && typeof value.text === 'string' && value.text.trim().length > 0
      })
      if (inboundMessages.length === 0) {
        return { success: true, message: 'No inbound WhatsApp command in this Meta delivery', statusCode: 202 }
      }

      const { data: project, error: projectError } = await supabaseAdmin
        .from(TABLES.projects)
        .select('org_id')
        .eq('id', projectId)
        .maybeSingle()
      if (projectError || typeof project?.org_id !== 'string' || !project.org_id) {
        logger.error({ projectError, webhookId: webhook.id, projectId }, 'Jarvis WhatsApp organization lookup failed')
        return { success: false, message: 'LayPilot WhatsApp organization lookup temporarily unavailable', statusCode: 503 }
      }
      const actorUserId = typeof workflow.published_by === 'string' ? workflow.published_by : ''
      if (!actorUserId) {
        logger.warn({ webhookId: webhook.id, workflowId }, 'Jarvis WhatsApp ingress has no published workflow owner')
        return { success: true, message: 'LayPilot WhatsApp ingress is not configured by an active workflow publisher', statusCode: 202 }
      }

      const started: string[] = []
      for (const event of inboundMessages) {
        const rawSender = String(event.senderId).replace(/^\+/, '')
        try {
          const result = await dispatchJarvisCommand({
            orgId: String(project.org_id),
            userId: actorUserId,
            command: String(event.text).trim(),
            channel: 'whatsapp',
            senderId: `+${rawSender}`,
            recipientId: String(event.recipientId),
            idempotencyKey: `meta-whatsapp:${crypto.createHash('sha256').update(String(event.id)).digest('hex')}`,
          })
          if (result.status === 'started') started.push(result.executionId)
          else logger.info({ webhookId: webhook.id, status: result.status, messageId: event.id }, 'Jarvis WhatsApp command was not dispatched')
        } catch (error) {
          if (error instanceof IdempotencyConflictError) {
            logger.warn({ webhookId: webhook.id, messageId: event.id }, 'Jarvis WhatsApp message ID was reused with a different command payload')
            continue
          }
          if (error instanceof JarvisDispatchError && (error.code === 'PLAN_LIMIT' || error.code === 'INVALID_INPUT')) {
            // Policy and quota refusals are final for this delivery. Acknowledge
            // them so Meta does not retry the same message indefinitely.
            logger.warn({ webhookId: webhook.id, messageId: event.id, code: error.code }, 'Jarvis WhatsApp command was refused by policy or quota')
            continue
          }
          logger.error({ webhookId: webhook.id, messageId: event.id, error }, 'Jarvis WhatsApp command dispatch failed')
          return { success: false, message: 'LayPilot WhatsApp dispatch temporarily unavailable', statusCode: 503 }
        }
      }
      return { success: true, message: 'LayPilot WhatsApp commands accepted', executionId: started[0], statusCode: 202 }
    }

    // Optional payload check set on the trigger: refuse a body that does not match before anything is reserved or run.
    const schemaFields = readTriggerSchema(serveDefinition, path)
    if (schemaFields.length > 0) {
      const problems = checkPayload(schemaFields, parsedBody)
      if (problems.length > 0) {
        return { success: false, message: `The request does not match what this webhook expects: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `; and ${problems.length - 5} more` : ''}`, statusCode: 400 }
      }
    }

    // Plan run limit. Checked before the delivery is reserved, so a refused delivery leaves nothing behind.
    // A failed check never drops a webhook: billing trouble must not lose the customer's events.
    try {
      const planCheck = await checkPlanLimitForProject(projectId)
      if (!planCheck.allowed) {
        logger.warn({ webhookId: webhook.id, plan: planCheck.plan }, 'Webhook run refused: plan run limit reached')
        return { success: false, message: planCheck.reason ?? 'Plan run limit reached', statusCode: 402 }
      }
    } catch (planError) {
      logger.error({ planError, webhookId: webhook.id }, 'Plan limit verification failed; requesting webhook retry')
      return { success: false, message: 'Plan limit verification is temporarily unavailable; retry this delivery', statusCode: 503 }
    }

    // Delivery identity must be derived from authenticated material. GitHub's
    // X-GitHub-Delivery and Shopify's X-Shopify-Webhook-Id are useful transport
    // identifiers but are not covered by their body HMAC, so a replay can alter
    // those headers to evade deduplication. Prefer signed event IDs; otherwise
    // use the verified body signature for deterministic native-provider retries.
    const payloadEventId = [payloadRecord?.event_id, payloadRecord?.eventId]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim() || null
    const twilioMessageId = [payloadRecord?.MessageSid, payloadRecord?.SmsMessageSid, payloadRecord?.SmsSid]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim()
    const twilioCallId = typeof payloadRecord?.CallSid === 'string' && payloadRecord.CallSid.trim()
      ? payloadRecord.CallSid.trim()
      : null
    const twilioRecordingId = typeof payloadRecord?.RecordingSid === 'string' && payloadRecord.RecordingSid.trim()
      ? payloadRecord.RecordingSid.trim()
      : null
    const twilioDeliveryKey = twilioMessageId
      ? `twilio:message:${twilioMessageId}:${String(payloadRecord?.MessageStatus || payloadRecord?.SmsStatus || 'received').toLowerCase()}`
      : twilioCallId
        ? `twilio:call:${twilioCallId}:${String(payloadRecord?.CallStatus || 'event').toLowerCase()}`
        : twilioRecordingId
          ? `twilio:recording:${twilioRecordingId}:${String(payloadRecord?.RecordingStatus || 'event').toLowerCase()}`
          : null
    const mailchimpData = payloadRecord?.data && typeof payloadRecord.data === 'object' && !Array.isArray(payloadRecord.data)
      ? payloadRecord.data as Record<string, unknown>
      : null
    const mailchimpIdentity = [mailchimpData?.id, mailchimpData?.email, mailchimpData?.email_address]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim()
    const mailchimpDeliveryKey = typeof payloadRecord?.type === 'string' && typeof payloadRecord?.fired_at === 'string' && mailchimpIdentity
      ? `mailchimp:${payloadRecord.type}:${payloadRecord.fired_at}:${mailchimpIdentity}`
      : null
    const calendlyPayload = payloadRecord?.payload && typeof payloadRecord.payload === 'object' && !Array.isArray(payloadRecord.payload)
      ? payloadRecord.payload as Record<string, unknown>
      : null
    const calendlyUri = typeof calendlyPayload?.uri === 'string' && calendlyPayload.uri.trim()
      ? calendlyPayload.uri.trim()
      : null
    const calendlyDeliveryKey = typeof payloadRecord?.event === 'string' && calendlyUri
      ? 'calendly:' + payloadRecord.event + ':' + calendlyUri
      : null
    const klaviyoBatch = Array.isArray(payloadRecord?.data) ? payloadRecord.data : []
    const klaviyoMeta = payloadRecord?.meta && typeof payloadRecord.meta === 'object'
      ? payloadRecord.meta as Record<string, unknown>
      : null
    const klaviyoWebhookId = typeof klaviyoMeta?.klaviyo_webhook_id === 'string' ? klaviyoMeta.klaviyo_webhook_id : 'unknown'
    const klaviyoEventIdentities = klaviyoBatch.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const entry = item as Record<string, unknown>
      const nested = entry.payload && typeof entry.payload === 'object' && !Array.isArray(entry.payload)
        ? (entry.payload as Record<string, unknown>).data
        : null
      const nestedRecord = nested && typeof nested === 'object' && !Array.isArray(nested) ? nested as Record<string, unknown> : null
      const id = typeof entry.external_id === 'string' ? entry.external_id : typeof nestedRecord?.id === 'string' ? nestedRecord.id : null
      const topic = typeof entry.topic === 'string' ? entry.topic : 'unknown'
      return id ? `${topic}:${id}` : null
    }).filter((value): value is string => Boolean(value)).sort()
    const klaviyoDeliveryKey = klaviyoEventIdentities.length > 0
      ? `klaviyo:${klaviyoWebhookId}:${crypto.createHash('sha256').update(klaviyoEventIdentities.join('|')).digest('hex')}`
      : null
    const webflowPayload = payloadRecord?.payload && typeof payloadRecord.payload === 'object' && !Array.isArray(payloadRecord.payload)
      ? payloadRecord.payload as Record<string, unknown>
      : null
    const webflowEventId = [webflowPayload?.id, payloadRecord?.id]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim()
    const metaDeliveryKey = signatureType === 'meta' ? resolveMetaDeliveryKey(payloadRecord) : null
    const payloadDeliveryKey = signatureType === 'calendly'
      ? (calendlyDeliveryKey || payloadEventId || (verifiedSignature ? 'sig:' + verifiedSignature : null))
      : signatureType === 'bigcommerce'
      ? (providerDeliveryId ? 'bigcommerce:' + providerDeliveryId : null)
      : signatureType === 'webflow'
      ? (payloadEventId || webflowEventId || (verifiedSignature ? `sig:${verifiedSignature}` : null))
      : signatureType === 'meta'
      ? (metaDeliveryKey || (verifiedSignature ? `sig:${verifiedSignature}` : null))
      : signatureType === 'mailchimp'
      ? (payloadEventId || mailchimpDeliveryKey || (verifiedSignature ? `sig:${verifiedSignature}` : null))
      : signatureType === 'twilio'
      ? (twilioDeliveryKey || payloadEventId || (typeof payloadRecord?.id === 'string' && payloadRecord.id.trim() ? payloadRecord.id.trim() : null))
      : signatureType === 'klaviyo'
        ? (klaviyoDeliveryKey || (verifiedSignature ? `sig:${verifiedSignature}` : null))
        : signatureType === 'paypal'
          ? (typeof payloadRecord?.id === 'string' && payloadRecord.id.trim() ? `paypal:${payloadRecord.id.trim()}` : null)
          : signatureType === 'telegram'
        ? (typeof payloadRecord?.update_id === 'number' && Number.isSafeInteger(payloadRecord.update_id) && payloadRecord.update_id >= 0
          ? `telegram:${payloadRecord.update_id}`
          : null)
        : signatureType === 'paystack' || signatureType === 'flutterwave'
        ? paymentDeliveryKey(signatureType, parsedBody)
        : signatureType === 'stripe'
        ? (typeof payloadRecord?.id === 'string' && payloadRecord.id.trim() ? payloadRecord.id.trim() : payloadEventId)
        : signatureType === 'github' || signatureType === 'shopify'
          ? (payloadEventId || (verifiedSignature ? `sig:${verifiedSignature}` : null))
          // Our generic signed webhook: a top-level `id` is often the record's id (a customer, an order),
          // so it only identifies a delivery together with the exact body.
          : signatureType === 'hmac_sha256'
          ? (payloadEventId || (typeof payloadRecord?.id === 'string' && payloadRecord.id.trim()
            ? `id:${payloadRecord.id.trim()}:${crypto.createHash('sha256').update(body).digest('hex')}`
            : null))
          : (payloadEventId || (typeof payloadRecord?.id === 'string' && payloadRecord.id.trim() ? payloadRecord.id.trim() : null))
    const rawIdempotencyKey = payloadDeliveryKey
      || (verifiedSignature ? `sig:${verifiedSignature}` : null)
    // Keep provider-native identities unchanged when they fit the ledger contract.
    // Long but valid provider event IDs (for example Calendly URIs) are represented
    // by a deterministic digest instead of rejecting a legitimate delivery.
    const idempotencyKey = rawIdempotencyKey && rawIdempotencyKey.length > 200
      ? `sha256:${crypto.createHash('sha256').update(rawIdempotencyKey).digest('hex')}`
      : rawIdempotencyKey
    let executionId = `exec-${crypto.randomUUID()}`
    let deliveryReserved = false
    let deliveryAttached = false
    if (idempotencyKey) {
      const { data: reservation, error: reserveError } = await supabaseAdmin.rpc('reserve_webhook_delivery', { p_webhook_id: String(webhook.id), p_idempotency_key: idempotencyKey, p_execution_id: executionId })
      if (reserveError || !reservation || typeof reservation !== 'object') {
        logger.error({ reserveError, webhookId: webhook.id }, 'Failed to reserve webhook delivery')
        return { success: false, message: 'Unable to accept webhook delivery', statusCode: 503 }
      }
      const reserved = reservation as { reserved?: boolean; execution_id?: string | null; status?: string }
      if (!reserved.reserved) {
        if (reserved.execution_id) return { success: true, message: 'Webhook delivery already accepted', executionId: String(reserved.execution_id), statusCode: 202 }
        return { success: true, message: 'Webhook delivery is already being processed', statusCode: 202 }
      }
      deliveryReserved = true
    }

    try {
      // Persist first without publishing to the worker. The worker must not be able
      // to claim this execution before the idempotency reservation is attached
      // and finalized; otherwise a DB hiccup could release the key after side
      // effects have already started. The durable pending-execution recovery
      // scan covers a crash or queue outage after this point.
      executionId = await startExecution({ executionId, workflowId, projectId, triggeredBy: 'webhook', triggerData: safeBody, workflowDefinition: serveDefinition, workflowVersion: serveVersion, background: false, sourceWebhookId: String(webhook.id) })
      if (deliveryReserved && idempotencyKey) {
        const { data: attached, error: attachError } = await supabaseAdmin.rpc('attach_webhook_delivery', { p_webhook_id: String(webhook.id), p_idempotency_key: idempotencyKey, p_execution_id: executionId })
        if (attachError || attached !== true) {
          const { data: failedExecution, error: failExecutionError } = await supabaseAdmin
            .from(TABLES.executions)
            .update({ status: 'failed', error: encodeSensitiveField('executions', 'error', { message: 'Webhook delivery attachment failed', code: 'WEBHOOK_IDEMPOTENCY_ATTACH_FAILED' }), finished_at: new Date().toISOString() })
            .eq('id', executionId)
            .eq('status', 'pending')
            .select('id')
            .maybeSingle()
          if (failExecutionError || !failedExecution) {
            // Never release the idempotency reservation while its execution may still be pending.
            // A pending execution can be recovered or manually reconciled; releasing here could let
            // a provider retry create a second execution while the first is still recoverable.
            logger.error({ failExecutionError, webhookId: webhook.id, executionId }, 'Could not safely stop the unattached webhook execution; preserving its reservation')
            return {
              success: true,
              message: 'Webhook accepted; execution recovery is pending',
              executionId,
              statusCode: 202,
            }
          }
          const { error: releaseError } = await supabaseAdmin.rpc('release_webhook_delivery', { p_webhook_id: String(webhook.id), p_idempotency_key: idempotencyKey, p_execution_id: executionId })
          if (releaseError) logger.error({ releaseError, webhookId: webhook.id }, 'Failed to release unattached webhook reservation')
          throw new Error('Failed to attach webhook delivery')
        }
        deliveryAttached = true
        const { data: finished, error: finishError } = await supabaseAdmin.rpc('finish_webhook_delivery', {
          p_webhook_id: String(webhook.id),
          p_idempotency_key: idempotencyKey,
          p_reservation_token: executionId,
          p_status: 'queued',
        })
        if (finishError || finished !== true) {
          logger.error({ finishError, webhookId: webhook.id, executionId }, 'Failed to finalize webhook delivery reservation; preserving idempotency reservation')
          const { error: reconcileError } = await supabaseAdmin.rpc('reconcile_webhook_deliveries', { p_limit: 100 })
          if (reconcileError) logger.error({ reconcileError, webhookId: webhook.id, executionId }, 'Failed to reconcile webhook delivery reservation')
          // The execution is durable and the idempotency reservation is attached.
          // Acknowledge it so providers do not retry an already-accepted delivery.
          // The watchdog reconciles the ledger, then pending-execution recovery publishes it.
          return {
            success: true,
            message: 'Webhook accepted; delivery finalization is pending recovery',
            executionId,
            statusCode: 202,
          }
        }
      }
    } catch (error) {
      if (deliveryReserved && idempotencyKey && !deliveryAttached) {
        const { error: releaseError } = await supabaseAdmin.rpc('release_webhook_delivery', {
          p_webhook_id: String(webhook.id),
          p_idempotency_key: idempotencyKey,
          p_execution_id: executionId,
        })
        if (releaseError) logger.error({ releaseError, webhookId: webhook.id }, 'Failed to release webhook delivery reservation')
      }
      throw error
    }

    // Persist a one-way fingerprint of the authenticated idempotency identity.
    // GitHub/Shopify transport IDs are retained only as explicitly untrusted
    // diagnostics; they never participate in reservation or replay decisions.
    if (deliveryReserved && idempotencyKey) {
      const providerDeliveryId = signatureType === 'github'
        ? headers.get('x-github-delivery')
        : signatureType === 'shopify'
          ? headers.get('x-shopify-webhook-id')
          : null
      const safeProviderDeliveryId = providerDeliveryId && providerDeliveryId.length <= 200
        && !/[\u0000-\u001f\u007f]/.test(providerDeliveryId)
        ? providerDeliveryId
        : null
      const { error: identityError } = await supabaseAdmin
        .from('webhook_deliveries')
        .update({
          delivery_identity_hash: crypto.createHash('sha256').update(idempotencyKey).digest('hex'),
          ...(safeProviderDeliveryId ? {
            provider_delivery_id: safeProviderDeliveryId,
            provider_delivery_id_trust: 'untrusted',
          } : {}),
        })
        .eq('webhook_id', String(webhook.id))
        .eq('execution_id', executionId)
        .eq('idempotency_key', idempotencyKey)
      if (identityError) {
        // Ledger enrichment is diagnostic only; never undo an accepted delivery.
        logger.error({ identityError, webhookId: webhook.id, executionId }, 'Failed to persist webhook delivery identity metadata')
      }
    }

    // Publish only after the delivery reservation is in its durable queued state.
    // A publish failure is not an execution failure: the pending-execution
    // recovery scan republishes it after its bounded recovery delay.
    try {
      await enqueue('executions', {
        executionId,
        workflowId,
        projectId,
        triggeredBy: 'webhook',
        // No triggerData: it is persisted on the execution row and the worker loads it from there.
        timeoutMs: 300000,
      }, { jobId: executionId })
    } catch (queueError) {
      logger.warn({ queueError, webhookId: webhook.id, executionId }, 'Webhook execution persisted; queue recovery will publish it')
    }

    const { error: counterError } = await supabaseAdmin.rpc('increment_webhook_trigger', {
      p_webhook_id: String(webhook.id),
    })
    if (counterError) {
      logger.error({ err: counterError, webhookId: webhook.id, executionId }, 'Failed to update webhook delivery counter')
      return { success: true, message: 'Webhook queued; delivery counter update failed', executionId, statusCode: 202 }
    }

    // Capture the webhook payload into webhook_capture_snapshots so the
    // test-node panel can use it as a pinned sample for testing downstream
    // nodes without re-triggering the webhook. The capture is best-effort:
    // a failure is logged and swallowed so it cannot break the webhook
    // delivery itself. The capture runs AFTER the execution is queued and
    // the counter is incremented, so a capture failure does not lose any
    // delivery state. The org_id is looked up from the project (the
    // webhook → workflow → project → org chain is the tenant boundary).
    try {
      const { data: projectRow } = await safeSingle(
        supabaseAdmin.from(TABLES.projects).select('org_id').eq('id', projectId),
      )
      const orgId = String((projectRow as Record<string, unknown> | null)?.org_id || '')
      if (orgId) {
        await captureWebhookSnapshot({
          webhookId: String(webhook.id),
          workflowId,
          projectId,
          orgId,
          triggerData: safeBody,
          requestMethod: 'POST',
          requestContentType: String(headers.get('content-type') || ''),
          captureSource: 'auto',
        })
      }
    } catch (captureError) {
      logger.warn({ captureError, webhookId: webhook.id, executionId }, 'Webhook capture snapshot failed (non-blocking)')
    }

    // A webhook trigger set to "respond with a Respond to Webhook step" holds the caller until that step
    // answers. Only the public ingress waits; every other path acknowledges at once, as before.
    const responseMode = options?.waitForReply ? readResponseMode(serveDefinition, path) : null
    if (responseMode?.mode === 'respond_node') {
      const outcome = await waitForWebhookReply(executionId, responseMode.timeoutSeconds * 1000)
      if (outcome.kind === 'reply') {
        await discardWebhookReply(executionId)
        const reply: WebhookReply = outcome.reply
        return { success: true, message: 'Replied by the workflow', executionId, statusCode: reply.status, reply: { status: reply.status, headers: replyHeaders(reply), body: reply.body } }
      }
      if (outcome.kind === 'finished') {
        const failed = outcome.status !== 'completed'
        return {
          success: !failed,
          message: failed ? 'The workflow stopped before it could reply' : 'The workflow finished without a Respond to Webhook step',
          executionId,
          statusCode: failed ? (outcome.status === 'timeout' ? 504 : 500) : 200,
        }
      }
      return { success: true, message: 'Webhook received; the workflow is still running', executionId, statusCode: 202 }
    }

    return {
      success: true,
      message: 'Webhook received and queued',
      executionId,
      statusCode: 200,
    }
  } catch (err) {
    if (err instanceof ExecutionDisabledError) {
      return { success: false, message: 'Running workflows is switched off for this organization', statusCode: 503 }
    }
    logger.error({ err }, 'Error processing webhook')
    return {
      success: false,
      message: 'Internal error processing webhook',
      statusCode: 500,
    }
  }
}
