import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import type { AttentionBrief } from '@/services/laypilot-brief'
import { sendWithResend, type DigestEmail } from '@/services/review-digest'

/**
 * LayPilot's daily brief by email. Opt-in per person and per organization (off by default).
 *
 * The database decides WHO is due and claims them atomically (migration 20261222090000): at most one email per
 * person per 23 hours, never for viewers or removed members. This file builds the brief by counting (no model, no AI
 * budget), and sends counts and a link only. Names of workflows never leave the app in this email. When nothing needs
 * attention, nothing is sent, and the day's check is still used up, so the next one is a day later.
 */

export const BRIEF_EMAIL_INTERVAL_MS = 15 * 60 * 1000
export const BRIEF_EMAIL_MAX_PER_SWEEP = 50
const SAFE_EMAIL = /^[^\s<>"',;\\\u0000-\u001F]{1,64}@[^\s<>"',;\\\u0000-\u001F]{1,255}$/

export interface BriefEmailClaim { org_id: string; user_id: string; email: string; previous_sent_at: string | null }

export interface BriefEmailDeps {
  apiKey: string | null
  from: string | null
  appUrl: string | null
  claim(limit: number): Promise<BriefEmailClaim[]>
  release(claim: BriefEmailClaim): Promise<void>
  brief(orgId: string): Promise<AttentionBrief>
  send(email: DigestEmail, apiKey: string, from: string): Promise<boolean>
}

const clamp = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(99999, Math.floor(n))) : 0)

/** Counts and a link. Returns null when there is nothing to say. */
export function buildBriefEmail(to: string, brief: AttentionBrief, appUrl: string): DigestEmail | null {
  if (brief.items.length === 0) return null
  const lines: string[] = []
  const failing = brief.items.filter(i => i.kind === 'workflow_failures')
  if (failing.length > 0) {
    const runs = failing.reduce((sum, i) => sum + (i.kind === 'workflow_failures' ? clamp(i.count) : 0), 0)
    lines.push(`${runs} failed ${runs === 1 ? 'run' : 'runs'} in ${failing.length} ${failing.length === 1 ? 'workflow' : 'workflows'} in the last ${clamp(brief.windowHours)} hours${brief.truncated ? ' (at least)' : ''}`)
  }
  for (const item of brief.items) {
    if (item.kind === 'approvals_waiting') {
      const n = clamp(item.count)
      lines.push(`${n} ${n === 1 ? 'approval is' : 'approvals are'} waiting${item.oldestHours >= 24 ? `, the oldest for ${clamp(item.oldestHours)} hours` : ''}`)
    } else if (item.kind === 'credentials_invalid') {
      const n = clamp(item.count)
      lines.push(`${n} ${n === 1 ? 'connection has' : 'connections have'} stopped working`)
    }
  }
  const link = appUrl.replace(/\/+$/, '')
  const text = `LayPilot found ${lines.length === 1 ? 'something that needs' : 'things that need'} your attention in LaylaFlow:\n\n${lines.map(l => `- ${l}`).join('\n')}\n\nOpen LaylaFlow and ask LayPilot about it: ${link}\n\nYou can turn this email off in LayPilot.`
  const html = `<p>LayPilot found ${lines.length === 1 ? 'something that needs' : 'things that need'} your attention in LaylaFlow:</p><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul><p><a href="${link}">Open LaylaFlow</a> and ask LayPilot about it.</p><p style="color:#64748b;font-size:12px">You can turn this email off in LayPilot.</p>`
  return { to, subject: `LayPilot: ${lines.length === 1 ? 'something needs' : 'things need'} your attention`, text, html }
}

export async function sendBriefEmails(deps: BriefEmailDeps): Promise<{ sent: number; failed: number; empty: number; skipped: boolean }> {
  // Not configured: do nothing and claim nothing, so nobody's day is used up.
  if (!deps.apiKey || !deps.from || !deps.appUrl) return { sent: 0, failed: 0, empty: 0, skipped: true }
  const claims = await deps.claim(BRIEF_EMAIL_MAX_PER_SWEEP)
  const briefs = new Map<string, Promise<AttentionBrief | null>>()
  let sent = 0; let failed = 0; let empty = 0
  for (const claim of claims) {
    if (!SAFE_EMAIL.test(claim.email)) { await deps.release(claim); failed += 1; continue }
    // One brief per organization per sweep, however many people in it are due.
    if (!briefs.has(claim.org_id)) briefs.set(claim.org_id, deps.brief(claim.org_id).catch(() => null))
    const brief = await briefs.get(claim.org_id)!
    if (!brief) { await deps.release(claim); failed += 1; continue }
    const email = buildBriefEmail(claim.email, brief, deps.appUrl)
    if (!email) { empty += 1; continue }
    let ok = false
    try { ok = await deps.send(email, deps.apiKey, deps.from) } catch { ok = false }
    if (ok) sent += 1
    else { await deps.release(claim); failed += 1 }
  }
  return { sent, failed, empty, skipped: false }
}

export const defaultBriefEmailDeps = (): BriefEmailDeps => ({
  apiKey: process.env.RESEND_API_KEY || null,
  from: process.env.NOTIFICATION_FROM_EMAIL || null,
  appUrl: process.env.NEXT_PUBLIC_APP_URL || null,
  async claim(limit) {
    const { data, error } = await supabaseAdmin.rpc('claim_laypilot_brief_emails', { p_min_interval: '23 hours', p_limit: limit })
    if (error) throw new Error('claim failed')
    return (Array.isArray(data) ? data : []) as BriefEmailClaim[]
  },
  async release(claim) {
    await supabaseAdmin.rpc('release_laypilot_brief_email', { p_org_id: claim.org_id, p_user_id: claim.user_id, p_previous: claim.previous_sent_at })
  },
  // Loaded when first needed, so building and sending the email does not depend on the assistant's code.
  brief: async orgId => (await import('@/services/laypilot-brief')).buildAttentionBrief(orgId),
  send: sendWithResend,
})

let timer: ReturnType<typeof setInterval> | null = null
let running = false
let warnedUnconfigured = false

/** Runs one sweep. Never throws; logs counts only (never addresses or content). */
export async function runBriefEmailSweep(deps: BriefEmailDeps = defaultBriefEmailDeps()): Promise<void> {
  if (running) return
  running = true
  try {
    const result = await sendBriefEmails(deps)
    if (result.skipped) {
      if (!warnedUnconfigured) { warnedUnconfigured = true; logger.info('LayPilot brief emails are off (RESEND_API_KEY, NOTIFICATION_FROM_EMAIL or NEXT_PUBLIC_APP_URL not set)') }
    } else if (result.sent || result.failed || result.empty) logger.info({ sent: result.sent, failed: result.failed, empty: result.empty }, 'LayPilot brief emails')
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'LayPilot brief email sweep failed')
  } finally { running = false }
}

export function startBriefEmailSweep(): void {
  if (timer) return
  timer = setInterval(() => { void runBriefEmailSweep() }, BRIEF_EMAIL_INTERVAL_MS)
  timer.unref?.()
  void runBriefEmailSweep()
}
export function stopBriefEmailSweep(): void { if (timer) { clearInterval(timer); timer = null } }
