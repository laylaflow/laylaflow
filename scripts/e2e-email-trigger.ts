import crypto from 'node:crypto'
import { NextRequest } from 'next/server'
import { POST } from '../src/app/api/webhooks/email/resend/route'
import { supabaseAdmin, TABLES } from '../src/lib/db'
import { emailAddressFor } from '../src/services/inbound-email'

const endpointIds = process.argv.slice(2)
if (endpointIds.length < 2) throw new Error('Expected two persisted email webhook endpoint ids')

const domain = 'e2e.laylaflow.test'
const addressSecret = `e2e-email-address-${crypto.randomUUID()}`
const signingKey = crypto.randomBytes(32)
const signingSecret = `whsec_${signingKey.toString('base64')}`
process.env.RESEND_INBOUND_WEBHOOK_SECRET = signingSecret
process.env.EMAIL_INBOUND_DOMAIN = domain
process.env.EMAIL_INBOUND_SECRET = addressSecret
process.env.RESEND_API_KEY = 'e2e-test-key'

const { data: endpoints, error: endpointError } = await supabaseAdmin
  .from(TABLES.webhooks)
  .select('id,path,workflow_id,is_active')
  .in('id', endpointIds)
  .eq('is_active', true)
if (endpointError) throw new Error(`Could not inspect email workflow endpoints: ${endpointError.message}`)
if (!endpoints || endpoints.length !== endpointIds.length) throw new Error('One or more email workflow endpoints were not persisted')
const addresses = endpoints.map(endpoint => emailAddressFor({ id: String(endpoint.id), path: String(endpoint.path) }, domain, addressSecret))
if (addresses.some(address => !address)) throw new Error('Email endpoint did not generate a valid inbound address')

const originalFetch = globalThis.fetch
let failReceivedEmailLookup = false
globalThis.fetch = (async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.startsWith('https://api.resend.com/emails/receiving/')) {
    if (failReceivedEmailLookup) return new Response('temporarily unavailable', { status: 503 })
    return new Response(JSON.stringify({
      message_id: 'e2e-email-message-1',
      subject: 'Persisted email trigger E2E',
      text: 'Email body passed through the verified Resend ingress',
      html: '<p>Email body passed through the verified Resend ingress</p>',
      created_at: '2026-12-22T00:00:00.000Z',
      headers: { from: 'Ada Example <ada@example.test>' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return originalFetch(input, init)
}) as typeof fetch

const emailId = `e2e-email-${crypto.randomUUID()}`
const rawBody = JSON.stringify({
  type: 'email.received',
  data: {
    email_id: emailId,
    to: addresses,
    from: 'Ada Example <ada@example.test>',
    subject: 'Persisted email trigger E2E',
  },
})
const signedRequest = async (validSignature: boolean) => {
  const id = `msg_${crypto.randomUUID()}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = crypto.createHmac('sha256', signingKey).update(`${id}.${timestamp}.${rawBody}`).digest('base64')
  const request = new NextRequest('http://localhost/api/webhooks/email/resend', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': validSignature ? `v1,${signature}` : 'v1,invalid',
    },
    body: rawBody,
  })
  return POST(request)
}

try {
  const invalid = await signedRequest(false)
  if (invalid.status !== 401) throw new Error(`Resend email ingress accepted an invalid signature (${invalid.status})`)

  failReceivedEmailLookup = true
  const timeout = await signedRequest(true)
  if (timeout.status !== 503) throw new Error(`Resend lookup failure was not returned as retryable (received ${timeout.status})`)

  failReceivedEmailLookup = false
  const delivered = await signedRequest(true)
  const duplicate = await signedRequest(true)
  if (delivered.status !== 200 || duplicate.status !== 200) {
    throw new Error(`Valid Resend email deliveries were not acknowledged (received ${delivered.status}/${duplicate.status})`)
  }

  for (const endpoint of endpoints) {
    const { count, error } = await supabaseAdmin.from(TABLES.executions)
      .select('id', { count: 'exact', head: true })
      .eq('workflow_id', String(endpoint.workflow_id))
    if (error) throw new Error(`Could not inspect persisted email workflow execution: ${error.message}`)
    if (count !== 1) throw new Error(`Email delivery to ${String(endpoint.path)} created ${count} executions instead of one`)
  }
} finally {
  globalThis.fetch = originalFetch
}

// Bun keeps the process alive on open queue/Redis handles; the parent waits for exit.
process.exit(0)
