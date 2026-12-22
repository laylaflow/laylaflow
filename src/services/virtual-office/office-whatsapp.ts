// ===== Virtual Office — WhatsApp channel (server) =====
// A customer's WhatsApp message to the office's own number starts a run at the first desk, like the form and email do.
// Nothing is ever sent back from here: a reply is a proposal that a person approves (see agent-tool-broker).

import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { decryptCredentialAsync, encryptCredential } from '@/services/credential-vault'
import { answerMetaHandshake, checkMetaSignature } from '@/services/meta-leadgen-webhook'
import { normalizeMetaSocialEvents } from '@/services/social-event-normalizer'
import { limitEmailSender, limitIntakeOffice } from './office-intake-limits'
import { startIntakeRun } from './office-node-engine'
import { channelNotReadyReason, isInboundForNumber, newVerifyToken, newWhatsappCode, WHATSAPP_CODE_PATTERN, whatsappPayload, type WhatsappSettings } from './office-whatsapp-rules'
import { dispatchWhatsappTriggers } from '../whatsapp-trigger-dispatch'

type Row = Record<string, unknown>
export interface WhatsappChannel { code: string; verifyToken: string; enabled: boolean; phoneNumberId: string | null; hasSecret: boolean }
export class WhatsappChannelError extends Error {}

const aad = (orgId: string) => `office-whatsapp:${orgId}`
const COLUMNS = 'org_id,code,verify_token,app_secret_enc,phone_number_id,enabled'
const toChannel = (row: Row): WhatsappChannel => ({ code: String(row.code), verifyToken: String(row.verify_token), enabled: row.enabled === true, phoneNumberId: row.phone_number_id ? String(row.phone_number_id) : null, hasSecret: Boolean(row.app_secret_enc) })

export async function readWhatsappChannel(orgId: string): Promise<WhatsappChannel | null> {
  const { data, error } = await supabaseAdmin.from('office_whatsapp_channels').select(COLUMNS).eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`The WhatsApp settings could not be read: ${error.message}`)
  return data ? toChannel(data as Row) : null
}

/** Save the channel. The first save creates the private address and verify token; `replaceAddress` issues new ones. */
export async function saveWhatsappChannel(orgId: string, userId: string, settings: WhatsappSettings, replaceAddress: boolean): Promise<WhatsappChannel> {
  const { data: existingRow, error: readError } = await supabaseAdmin.from('office_whatsapp_channels').select(COLUMNS).eq('org_id', orgId).maybeSingle()
  if (readError) throw new Error(`The WhatsApp settings could not be read: ${readError.message}`)
  const existing = existingRow as Row | null
  const secretEnc = settings.appSecret ? encryptCredential({ secret: settings.appSecret }, aad(orgId)) : (existing?.app_secret_enc ? String(existing.app_secret_enc) : null)
  if (settings.enabled) {
    const reason = channelNotReadyReason({ phoneNumberId: settings.phoneNumberId, hasSecret: Boolean(secretEnc) })
    if (reason) throw new WhatsappChannelError(reason)
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = !existing || replaceAddress
    const { data, error } = await supabaseAdmin.from('office_whatsapp_channels').upsert({
      org_id: orgId,
      code: fresh ? newWhatsappCode() : String(existing!.code),
      verify_token: fresh ? newVerifyToken() : String(existing!.verify_token),
      app_secret_enc: secretEnc,
      phone_number_id: settings.phoneNumberId,
      enabled: settings.enabled,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'org_id' }).select(COLUMNS).single()
    if (!error) return toChannel(data as Row)
    const message = error.message.toLowerCase()
    if (message.includes('phone_number_id')) throw new WhatsappChannelError('That phone number is already connected to another office.')
    if (!message.includes('duplicate')) throw new Error(`The WhatsApp settings could not be saved: ${error.message}`)
  }
  throw new Error('The WhatsApp address could not be created. Try again.')
}

async function findByCode(code: string): Promise<Row | null> {
  if (!WHATSAPP_CODE_PATTERN.test(code)) return null
  const { data } = await supabaseAdmin.from('office_whatsapp_channels').select(COLUMNS).eq('code', code).maybeSingle()
  return (data as Row | null) ?? null
}

/** Meta's subscription handshake. Works as soon as the address exists, so Meta can be set up before the channel is switched on. */
export async function answerWhatsappHandshake(code: string, params: URLSearchParams): Promise<string | null> {
  const row = await findByCode(code)
  return row ? answerMetaHandshake(params, String(row.verify_token)) : null
}

export type WhatsappDelivery = { status: number; body: Record<string, unknown> } | Response

/** A signed delivery from Meta. Anything unknown, switched off or badly signed is refused before a run can start. */
export async function receiveWhatsapp(code: string, rawBody: string, signature: string | null): Promise<WhatsappDelivery> {
  const row = await findByCode(code)
  const gone = { status: 404, body: { success: false, message: 'Not found.' } }
  if (!row || row.enabled !== true || !row.app_secret_enc || !row.phone_number_id) return gone
  let secret = ''
  try {
    secret = String((await decryptCredentialAsync(String(row.app_secret_enc), aad(String(row.org_id)))).secret || '')
  } catch {
    logger.error({ orgId: String(row.org_id) }, 'WhatsApp app secret could not be opened')
    return { status: 503, body: { success: false, message: 'Temporarily unavailable.' } }
  }
  if (!secret || !checkMetaSignature(secret, rawBody, signature).ok) return { status: 401, body: { success: false, message: 'Invalid signature.' } }
  let body: unknown
  try { body = JSON.parse(rawBody) } catch { return { status: 400, body: { success: false, message: 'Invalid JSON.' } } }

  const orgId = String(row.org_id)
  const phoneNumberId = String(row.phone_number_id)
  const events = normalizeMetaSocialEvents(body).filter(event => isInboundForNumber(event, phoneNumberId))
  let started = 0
  let retry = false
  for (const event of events) {
    const payload = whatsappPayload(event)
    const limited = (await limitIntakeOffice(orgId)) ?? (await limitEmailSender(orgId, payload))
    if (limited) return limited
    const result = await startIntakeRun(orgId, payload, '/whatsapp', `field:${String(payload.event_id)}`)
    // The durable trigger event is persisted before acknowledging Meta. The worker
    // discovers and starts matching workflows asynchronously from that row.
    try {
      const persisted = await dispatchWhatsappTriggers({ orgId, phoneNumberId, event })
      if (!persisted) retry = true
    } catch (error) {
      logger.error({ orgId, eventId: event.id, correlationId: `whatsapp:${event.id ?? 'missing'}`, error }, 'WhatsApp trigger event was not durably persisted')
      retry = true
    }
    if (result.ok) started += 1
    // A paused office or a full run cap answers 409. Meta would only repeat the message, so accept it and move on.
    else if (result.status !== 409) retry = true
  }
  // 503 asks Meta to deliver again. Each message has a fixed event id, so a repeat can never start a second run.
  if (retry) return { status: 503, body: { success: false, message: 'Temporarily unavailable.' } }
  return { status: 200, body: { success: true, received: events.length, started } }
}
