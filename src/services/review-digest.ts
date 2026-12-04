import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'

/**
 * Email digests for reviewers (owners and admins) when MCP requests or workflow approvals wait.
 * The database decides WHO gets one and claims it atomically (migration 0074): at most one per
 * person per hour, only when something new is waiting, never for items they queued themselves
 * unless they are the only reviewer, and not for people who opted out. This file only builds the
 * message and sends it. The message holds counts and a link, nothing from the requests.
 */

export const REVIEW_DIGEST_INTERVAL_MS = 5 * 60 * 1000
export const REVIEW_DIGEST_MAX_PER_SWEEP = 50
const RESEND_URL = 'https://api.resend.com/emails'

export interface DigestClaim { org_id: string; user_id: string; email: string; item_count: number; previous_notified_at: string | null }
export interface DigestEmail { to: string; subject: string; text: string; html: string }

export interface DigestDeps {
  apiKey: string | null
  from: string | null
  appUrl: string | null
  claim(limit: number): Promise<DigestClaim[]>
  release(claim: DigestClaim): Promise<void>
  send(email: DigestEmail, apiKey: string, from: string): Promise<boolean>
}

const SAFE_EMAIL = /^[^\s<>"',;\\\u0000-\u001F]{1,64}@[^\s<>"',;\\\u0000-\u001F]{1,255}$/

export function buildDigestEmail(claim: Pick<DigestClaim, 'email' | 'item_count'>, appUrl: string): DigestEmail {
  const raw = Number(claim.item_count)
  const count = Number.isFinite(raw) ? Math.max(1, Math.min(9999, Math.floor(raw))) : 1
  const noun = count === 1 ? 'item is' : 'items are'
  const link = appUrl.replace(/\/+$/, '')
  const text = `${count} ${noun} waiting for your review in LaylaFlow.\n\nOpen LaylaFlow to review: ${link}\n\nYou can turn these emails off on the Approvals page.`
  const html = `<p>${count} ${noun} waiting for your review in LaylaFlow.</p><p><a href="${link}">Open LaylaFlow</a></p><p style="color:#64748b;font-size:12px">You can turn these emails off on the Approvals page.</p>`
  return { to: claim.email, subject: `${count} ${noun} waiting for your review`, text, html }
}

export async function sendReviewDigests(deps: DigestDeps): Promise<{ sent: number; failed: number; skipped: boolean }> {
  // Not configured: do nothing, and claim nothing, so nobody is marked as notified.
  if (!deps.apiKey || !deps.from || !deps.appUrl) return { sent: 0, failed: 0, skipped: true }
  const claims = await deps.claim(REVIEW_DIGEST_MAX_PER_SWEEP)
  let sent = 0
  let failed = 0
  for (const claim of claims) {
    if (!SAFE_EMAIL.test(claim.email)) { await deps.release(claim); failed += 1; continue }
    let ok = false
    try { ok = await deps.send(buildDigestEmail(claim, deps.appUrl), deps.apiKey, deps.from) } catch { ok = false }
    if (ok) sent += 1
    else { await deps.release(claim); failed += 1 }
  }
  return { sent, failed, skipped: false }
}

export async function sendWithResend(email: DigestEmail, apiKey: string, from: string): Promise<boolean> {
  const response = await fetch(RESEND_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  await response.body?.cancel().catch(() => undefined)
  return response.ok
}

export const defaultDigestDeps = (): DigestDeps => ({
  apiKey: process.env.RESEND_API_KEY || null,
  from: process.env.NOTIFICATION_FROM_EMAIL || null,
  appUrl: process.env.NEXT_PUBLIC_APP_URL || null,
  async claim(limit) {
    const { data, error } = await supabaseAdmin.rpc('claim_review_digests', { p_min_interval: '1 hour', p_limit: limit })
    if (error) throw new Error('claim failed')
    return (Array.isArray(data) ? data : []) as DigestClaim[]
  },
  async release(claim) {
    await supabaseAdmin.rpc('release_review_digest', { p_org_id: claim.org_id, p_user_id: claim.user_id, p_previous: claim.previous_notified_at })
  },
  send: sendWithResend,
})

let timer: ReturnType<typeof setInterval> | null = null
let running = false
let warnedUnconfigured = false

/** Runs one sweep. Never throws; logs counts only (never addresses or content). */
export async function runReviewDigestSweep(deps: DigestDeps = defaultDigestDeps()): Promise<void> {
  if (running) return
  running = true
  try {
    const result = await sendReviewDigests(deps)
    if (result.skipped) {
      if (!warnedUnconfigured) { warnedUnconfigured = true; logger.info('Reviewer email digests are off (RESEND_API_KEY, NOTIFICATION_FROM_EMAIL or NEXT_PUBLIC_APP_URL not set)') }
    } else if (result.sent || result.failed) logger.info({ sent: result.sent, failed: result.failed }, 'Reviewer email digests')
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Reviewer email digest sweep failed')
  } finally { running = false }
}

export function startReviewDigestSweep(): void {
  if (timer) return
  timer = setInterval(() => { void runReviewDigestSweep() }, REVIEW_DIGEST_INTERVAL_MS)
  timer.unref?.()
  void runReviewDigestSweep()
}
export function stopReviewDigestSweep(): void { if (timer) { clearInterval(timer); timer = null } }
