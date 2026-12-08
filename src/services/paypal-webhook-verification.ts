import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'

export interface PayPalWebhookHeaders {
  transmissionId: string
  transmissionTime: string
  certUrl: string
  authAlgo: string
  transmissionSig: string
}

function paypalBase(sandbox: boolean): string {
  return sandbox ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com'
}

function readHeaders(headers: Headers): PayPalWebhookHeaders | null {
  const transmissionId = headers.get('paypal-transmission-id')?.trim() || ''
  const transmissionTime = headers.get('paypal-transmission-time')?.trim() || ''
  const certUrl = headers.get('paypal-cert-url')?.trim() || ''
  const authAlgo = headers.get('paypal-auth-algo')?.trim() || ''
  const transmissionSig = headers.get('paypal-transmission-sig')?.trim() || ''
  if (!/^(?!\d+$)[A-Za-z0-9_]+\S+$/.test(transmissionId) || transmissionId.length > 50 || !transmissionTime || transmissionTime.length > 100 || !certUrl || certUrl.length > 500 || !authAlgo || !transmissionSig || transmissionSig.length > 500 || /[\r\n]/.test(transmissionSig)) return null
  if (authAlgo !== 'SHA256withRSA') return null
  const timestamp = Date.parse(transmissionTime)
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 5 * 60 * 1000) return null
  try {
    const cert = new URL(certUrl)
    const allowedHosts = new Set(['api.paypal.com', 'api-m.paypal.com', 'api.sandbox.paypal.com', 'api-m.sandbox.paypal.com'])
    if (cert.protocol !== 'https:' || !allowedHosts.has(cert.hostname) || cert.port || cert.username || cert.password || cert.search || cert.hash || !cert.pathname.startsWith('/v1/notifications/certs/')) return null
  } catch {
    return null
  }
  return { transmissionId, transmissionTime, certUrl, authAlgo, transmissionSig }
}

/**
 * Verify PayPal's signed transmission through its official verification API.
 * The certificate URL is allowlisted before it is sent to PayPal; LaylaFlow
 * never fetches a sender-controlled certificate URL itself.
 */
export async function verifyPayPalWebhookDelivery(args: {
  body: string
  headers: Headers
  webhookId: string
  credentialData: Record<string, unknown>
}): Promise<boolean> {
  const header = readHeaders(args.headers)
  if (!header || !/^[A-Za-z0-9]{1,50}$/.test(args.webhookId.trim())) return false

  const clientId = String(args.credentialData.clientId || args.credentialData.client_id || args.credentialData.apiKey || '')
  const clientSecret = String(args.credentialData.clientSecret || args.credentialData.client_secret || '')
  if (!clientId || !clientSecret) throw new Error('Stored PayPal app credential is missing client ID or client secret')

  let webhookEvent: unknown
  try {
    webhookEvent = JSON.parse(args.body)
  } catch {
    return false
  }
  if (!webhookEvent || typeof webhookEvent !== 'object' || Array.isArray(webhookEvent)) return false
  const eventRecord = webhookEvent as Record<string, unknown>
  const eventId = typeof eventRecord.id === 'string' ? eventRecord.id.trim() : ''
  const eventType = typeof eventRecord.event_type === 'string' ? eventRecord.event_type.trim() : ''
  if (!eventId || eventId.length > 200 || !eventType || eventType.length > 200) return false

  const base = paypalBase(args.credentialData.sandbox === true || args.credentialData.sandbox === 'true' || args.credentialData.environment === 'sandbox')
  const tokenResponse = await fetchWithoutRedirects(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope: 'https://uri.paypal.com/services/applications/webhooks https://uri.paypal.com/services/applications/verify-webhook-signature',
    }).toString(),
    signal: AbortSignal.timeout(15000),
  })
  const tokenData = await readBoundedJson(tokenResponse)
  const tokenRecord = tokenData as Record<string, unknown>
  if (!tokenResponse.ok || typeof tokenRecord?.access_token !== 'string') {
    throw new Error(`PayPal OAuth verification request failed (${tokenResponse.status})`)
  }
  const grantedScopes = typeof tokenRecord.scope === 'string' ? tokenRecord.scope.split(/\s+/) : []
  if (!grantedScopes.includes('https://uri.paypal.com/services/applications/verify-webhook-signature')) {
    throw new Error('PayPal app credential is missing the Verify Webhook Signature API permission')
  }

  const verifyResponse = await fetchWithoutRedirects(`${base}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${String(tokenRecord.access_token)}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      transmission_id: header.transmissionId,
      transmission_time: header.transmissionTime,
      cert_url: header.certUrl,
      auth_algo: header.authAlgo,
      transmission_sig: header.transmissionSig,
      webhook_id: args.webhookId,
      webhook_event: webhookEvent,
    }),
    signal: AbortSignal.timeout(15000),
  })
  const verifyData = await readBoundedJson(verifyResponse)
  if (!verifyResponse.ok) throw new Error(`PayPal signature verification API failed (${verifyResponse.status})`)
  return (verifyData as Record<string, unknown>)?.verification_status === 'SUCCESS'
}
