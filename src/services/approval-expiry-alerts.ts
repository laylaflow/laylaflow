import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { sendWithResend } from './review-digest'

/**
 * Expiry alerts for owners and admins: when a human approval expires without a decision,
 * expire_human_approvals cancels the run (status 'cancelled', code APPROVAL_EXPIRED). The
 * reviewer digests only count pending approvals and the failure alert sweep only covers
 * failed/timeout runs, so that cancellation used to be silent. The database decides WHO
 * gets an alert and claims it atomically (migration 20261218110000): at most one per
 * person per hour, only when an approval expired since the person's last alert, never for
 * runs the person requested themselves unless they are the only owner/admin. This file
 * only builds the message and sends it. The message holds counts and a link, nothing from
 * the runs.
 */

export const APPROVAL_EXPIRY_ALERT_INTERVAL_MS = 5 * 60 * 1000
export const APPROVAL_EXPIRY_ALERT_MAX_PER_SWEEP = 50

const SAFE_EMAIL = /^[^\s<>"',;\\\u0000-\u001F]{1,64}@[^\s<>"',;\\\u0000-\u001F]{1,255}$/

export interface ExpiryAlertClaim { org_id: string; user_id: string; email: string; item_count: number; previous_notified_at: string | null }
export interface ExpiryAlertEmail { to: string; subject: string; text: string; html: string }

export interface ApprovalExpiryDeps {
  apiKey: string | null
  from: string | null
  appUrl: string | null
  claim(limit: number): Promise<ExpiryAlertClaim[]>
  release(claim: ExpiryAlertClaim): Promise<void>
  send(email: ExpiryAlertEmail, apiKey: string, from: string): Promise<boolean>
}

export function buildExpiryAlertEmail(alert: Pick<ExpiryAlertClaim, 'email' | 'item_count'>, appUrl: string): ExpiryAlertEmail {
  const raw = Number(alert.item_count)
  const count = Number.isFinite(raw) ? Math.max(1, Math.min(9999, Math.floor(raw))) : 1
  const noun = count === 1 ? 'approval was' : 'approvals were'
  const link = appUrl.replace(/\/+$/, '')
  const text = `${count} ${noun} not decided in time, so ${count === 1 ? 'its workflow run was' : 'their workflow runs were'} stopped in LaylaFlow.\n\nRe-run the workflows or raise the approval time window: ${link}\n\nYou can turn these emails off on the Approvals page.`
  const html = `<p>${count} ${noun} not decided in time, so ${count === 1 ? 'its workflow run was' : 'their workflow runs were'} stopped in LaylaFlow.</p><p><a href="${link}">Open LaylaFlow</a></p><p style="color:#64748b;font-size:12px">You can turn these emails off on the Approvals page.</p>`
  return { to: alert.email, subject: `${count} ${count === 1 ? 'approval' : 'approvals'} expired without a decision`, text, html }
}

export async function sendApprovalExpiryAlerts(deps: ApprovalExpiryDeps): Promise<{ sent: number; failed: number; skipped: boolean }> {
  // Not configured: do nothing, and claim nothing, so nobody is marked as notified.
  if (!deps.apiKey || !deps.from || !deps.appUrl) return { sent: 0, failed: 0, skipped: true }
  const claims = await deps.claim(APPROVAL_EXPIRY_ALERT_MAX_PER_SWEEP)
  let sent = 0
  let failed = 0
  for (const alert of claims) {
    if (!SAFE_EMAIL.test(alert.email)) { await deps.release(alert); failed += 1; continue }
    let ok = false
    try { ok = await deps.send(buildExpiryAlertEmail(alert, deps.appUrl), deps.apiKey, deps.from) } catch { ok = false }
    if (ok) sent += 1
    else { await deps.release(alert); failed += 1 }
  }
  return { sent, failed, skipped: false }
}

export const defaultApprovalExpiryDeps = (): ApprovalExpiryDeps => ({
  apiKey: process.env.RESEND_API_KEY || null,
  from: process.env.NOTIFICATION_FROM_EMAIL || null,
  appUrl: process.env.NEXT_PUBLIC_APP_URL || null,
  async claim(limit) {
    const { data, error } = await supabaseAdmin.rpc('claim_approval_expiry_alerts', { p_min_interval: '1 hour', p_limit: limit })
    if (error) throw new Error('claim failed')
    return (Array.isArray(data) ? data : []) as ExpiryAlertClaim[]
  },
  async release(alert) {
    await supabaseAdmin.rpc('release_approval_expiry_alert', { p_org_id: alert.org_id, p_user_id: alert.user_id, p_previous: alert.previous_notified_at })
  },
  send: sendWithResend,
})

let timer: ReturnType<typeof setInterval> | null = null
let running = false
let warnedUnconfigured = false

/** Runs one sweep. Never throws; logs counts only (never addresses or content). */
export async function runApprovalExpiryAlertSweep(deps: ApprovalExpiryDeps = defaultApprovalExpiryDeps()): Promise<void> {
  if (running) return
  running = true
  try {
    const result = await sendApprovalExpiryAlerts(deps)
    if (result.skipped) {
      if (!warnedUnconfigured) { warnedUnconfigured = true; logger.info('Approval expiry email alerts are off (RESEND_API_KEY, NOTIFICATION_FROM_EMAIL or NEXT_PUBLIC_APP_URL not set)') }
    } else if (result.sent || result.failed) logger.info({ sent: result.sent, failed: result.failed }, 'Approval expiry email alerts')
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Approval expiry alert sweep failed')
  } finally { running = false }
}

export function startApprovalExpiryAlertSweep(): void {
  if (timer) return
  timer = setInterval(() => { void runApprovalExpiryAlertSweep() }, APPROVAL_EXPIRY_ALERT_INTERVAL_MS)
  timer.unref?.()
  void runApprovalExpiryAlertSweep()
}
export function stopApprovalExpiryAlertSweep(): void { if (timer) { clearInterval(timer); timer = null } }
