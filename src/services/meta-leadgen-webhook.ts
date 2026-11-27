import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { verifyMetaWebhookSignature, verifyMetaVerifyToken } from '@/services/webhook-signatures'

/**
 * Platform-level Facebook Lead Ads webhook.
 *
 * Meta sends one signed notification per new lead to a single URL for the whole app. A notification
 * carries only ids (lead, form, page), never the answers, so it is used as a "wake up now" signal:
 * every enabled Lead Ads trigger watching that form is scheduled for an immediate poll. The poll
 * fetches the lead with that trigger's own connection and starts the run through the same
 * checks, cursor and `event:<trigger>:<lead>` idempotency key as scheduled polling, so a retried,
 * duplicated or out-of-order notification can never start a second run for the same lead.
 */

const NUMERIC_ID = /^\d{5,30}$/
const MAX_NOTICES = 200

export interface LeadgenNotice {
  leadId: string
  formId: string
  pageId: string
  createdTime: number | null
}

export type MetaWebhookConfig =
  | { configured: true; appSecret: string; verifyToken: string }
  | { configured: false }

export function metaWebhookConfig(env: Record<string, string | undefined> = process.env): MetaWebhookConfig {
  const appSecret = env.META_APP_SECRET?.trim() ?? ''
  const verifyToken = env.META_WEBHOOK_VERIFY_TOKEN?.trim() ?? ''
  return appSecret && verifyToken ? { configured: true, appSecret, verifyToken } : { configured: false }
}

/** Meta's GET subscription handshake: returns the challenge to echo, or null to refuse. */
export function answerMetaHandshake(params: URLSearchParams, verifyToken: string): string | null {
  if (params.get('hub.mode') !== 'subscribe') return null
  if (!verifyMetaVerifyToken(verifyToken, params.get('hub.verify_token'))) return null
  const challenge = params.get('hub.challenge') ?? ''
  return /^[A-Za-z0-9_-]{1,256}$/.test(challenge) ? challenge : null
}

export type SignatureCheck = { ok: true } | { ok: false; reason: 'missing_signature' | 'bad_signature' }

export function checkMetaSignature(appSecret: string, rawBody: string, header: string | null): SignatureCheck {
  if (!header) return { ok: false, reason: 'missing_signature' }
  return verifyMetaWebhookSignature(appSecret, rawBody, header) ? { ok: true } : { ok: false, reason: 'bad_signature' }
}

/** Lead notices in a signed body. Anything that is not a well-formed `leadgen` change is ignored. */
export function parseLeadgenNotices(body: unknown): LeadgenNotice[] {
  if (!body || typeof body !== 'object') return []
  const record = body as Record<string, unknown>
  if (record.object !== 'page' || !Array.isArray(record.entry)) return []
  const notices = new Map<string, LeadgenNotice>()
  for (const entry of record.entry as unknown[]) {
    const changes = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).changes : null
    if (!Array.isArray(changes)) continue
    for (const change of changes as unknown[]) {
      if (!change || typeof change !== 'object') continue
      const { field, value } = change as Record<string, unknown>
      if (field !== 'leadgen' || !value || typeof value !== 'object') continue
      const v = value as Record<string, unknown>
      const leadId = String(v.leadgen_id ?? '')
      const formId = String(v.form_id ?? '')
      const pageId = String(v.page_id ?? '')
      if (!NUMERIC_ID.test(leadId) || !NUMERIC_ID.test(formId) || !NUMERIC_ID.test(pageId)) continue
      const created = Number(v.created_time)
      notices.set(leadId, { leadId, formId, pageId, createdTime: Number.isFinite(created) ? created : null })
      if (notices.size >= MAX_NOTICES) return [...notices.values()]
    }
  }
  return [...notices.values()]
}

/** Stable key for a notice, usable for logs and any future per-delivery dedupe. */
export function leadNoticeKey(notice: LeadgenNotice): string {
  return crypto.createHash('sha256').update(`${notice.pageId}:${notice.formId}:${notice.leadId}`).digest('hex').slice(0, 32)
}

/**
 * Schedule an immediate poll for every enabled Lead Ads trigger watching one of these forms.
 * Returns how many triggers were woken. A database failure is thrown so the route answers 5xx and
 * Meta retries the delivery (waking is idempotent).
 */
export async function wakeLeadTriggers(formIds: string[]): Promise<number> {
  const unique = [...new Set(formIds)].filter(id => NUMERIC_ID.test(id))
  if (unique.length === 0) return 0
  const nowIso = new Date().toISOString()
  let woken = 0
  for (const formId of unique) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.workflow_event_triggers)
      .update({ next_poll_at: nowIso, updated_at: nowIso })
      .eq('integration', 'facebook_lead_ads')
      .eq('enabled', true)
      .eq('config->>formId', formId)
      .is('claimed_at', null)
      .select('id')
    if (error) throw new Error(`Could not schedule Lead Ads triggers: ${error.message}`)
    woken += Array.isArray(data) ? data.length : 0
  }
  return woken
}
