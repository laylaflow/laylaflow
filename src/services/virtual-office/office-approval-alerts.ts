// ===== Virtual Office — remind and escalate approvals that are waiting (server) =====
//
// Runs on the office sweep. For every run waiting for a decision it works out how long the current approval
// request has waited, claims the reminder or the escalation once (so two sweeps never email twice) and emails
// the right people. Emails hold counts and a link only. Without email configured nothing is claimed.

import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { sendWithResend, type DigestEmail } from '@/services/review-digest'
import { buildApprovalAlertEmail, decideApprovalAlert, DEFAULT_APPROVAL_SETTINGS, type ApprovalAlertSettings } from './approval-alert-rules'

type Row = Record<string, unknown>
const BATCH = 200
const SAFE_EMAIL = /^[^\s<>"',;\\\u0000-\u001F]{1,64}@[^\s<>"',;\\\u0000-\u001F]{1,255}$/

export interface Recipient { userId: string; email: string }

export interface ApprovalAlertDeps {
  apiKey: string | null
  from: string | null
  appUrl: string | null
  send(email: DigestEmail, apiKey: string, from: string): Promise<boolean>
}

export const defaultApprovalAlertDeps = (): ApprovalAlertDeps => ({
  apiKey: process.env.RESEND_API_KEY || null,
  from: process.env.NOTIFICATION_FROM_EMAIL || null,
  appUrl: process.env.NEXT_PUBLIC_APP_URL || null,
  send: sendWithResend,
})

export async function readApprovalSettings(orgId: string): Promise<ApprovalAlertSettings> {
  const { data, error } = await supabaseAdmin.from('office_approval_settings').select('backup_approver_id,remind_after_minutes,escalate_after_minutes,require_two_approvers').eq('org_id', orgId).maybeSingle()
  if (error) throw new Error(`Approval settings could not be read: ${error.message}`)
  const row = data as Row | null
  if (!row) return { ...DEFAULT_APPROVAL_SETTINGS }
  return {
    backupApproverId: row.backup_approver_id ? String(row.backup_approver_id) : null,
    remindAfterMinutes: Number(row.remind_after_minutes),
    escalateAfterMinutes: Number(row.escalate_after_minutes),
    requireTwoApprovers: row.require_two_approvers === true,
  }
}

/** Owners and admins who can decide, with an email address and who have not turned review emails off. */
export async function loadApprovers(orgId: string): Promise<Recipient[]> {
  const { data, error } = await supabaseAdmin.from(TABLES.organization_members).select('user_id,email').eq('org_id', orgId).eq('status', 'active').in('role', ['owner', 'admin'])
  if (error) throw new Error(`Approvers could not be read: ${error.message}`)
  const people = ((data ?? []) as Row[]).filter(row => row.user_id && typeof row.email === 'string' && SAFE_EMAIL.test(row.email)).map(row => ({ userId: String(row.user_id), email: String(row.email) }))
  if (people.length === 0) return []
  const { data: off } = await supabaseAdmin.from('review_notification_state').select('user_id').eq('org_id', orgId).eq('email_enabled', false).in('user_id', people.map(person => person.userId))
  const muted = new Set(((off ?? []) as Row[]).map(row => String(row.user_id)))
  return people.filter(person => !muted.has(person.userId))
}

/** Claim one alert for one approval request. True only for the sweep that wins it. */
async function claim(orgId: string, runId: string, requestedAt: string, column: 'reminder_sent_at' | 'escalated_at', nowIso: string): Promise<boolean> {
  await supabaseAdmin.from('office_approval_alerts').upsert({ run_id: runId, requested_at: requestedAt, org_id: orgId }, { onConflict: 'run_id,requested_at', ignoreDuplicates: true })
  const { data } = await supabaseAdmin.from('office_approval_alerts').update({ [column]: nowIso }).eq('run_id', runId).eq('requested_at', requestedAt).is(column, null).select('run_id')
  return Array.isArray(data) && data.length > 0
}

async function release(runId: string, requestedAt: string, column: 'reminder_sent_at' | 'escalated_at'): Promise<void> {
  await supabaseAdmin.from('office_approval_alerts').update({ [column]: null }).eq('run_id', runId).eq('requested_at', requestedAt)
}

export interface ApprovalAlertResult { reminded: number; escalated: number; emails: number; skipped: boolean }

export async function sweepOfficeApprovalAlerts(now = new Date(), deps: ApprovalAlertDeps = defaultApprovalAlertDeps()): Promise<ApprovalAlertResult> {
  const result: ApprovalAlertResult = { reminded: 0, escalated: 0, emails: 0, skipped: false }
  // Not configured: claim nothing, so nothing is marked as sent.
  if (!deps.apiKey || !deps.from || !deps.appUrl) return { ...result, skipped: true }

  const { data: runs, error } = await supabaseAdmin.from(TABLES.virtual_office_runs).select('id,org_id').eq('status', 'waiting_approval').order('updated_at', { ascending: true }).limit(BATCH)
  if (error || !runs || runs.length === 0) return result
  const runRows = runs as Row[]
  const { data: events } = await supabaseAdmin.from(TABLES.virtual_office_desk_events).select('run_id,created_at').eq('event', 'approval_requested').in('run_id', runRows.map(row => String(row.id))).order('created_at', { ascending: false })
  // The newest request for each run: that is the approval it is waiting on now.
  const requestedAt = new Map<string, string>()
  for (const event of (events ?? []) as Row[]) { const id = String(event.run_id); if (!requestedAt.has(id)) requestedAt.set(id, String(event.created_at)) }

  const byOrg = new Map<string, string[]>()
  for (const row of runRows) { const list = byOrg.get(String(row.org_id)) ?? []; list.push(String(row.id)); byOrg.set(String(row.org_id), list) }

  for (const [orgId, runIds] of byOrg) {
    try {
      const settings = await readApprovalSettings(orgId)
      const { data: existing } = await supabaseAdmin.from('office_approval_alerts').select('run_id,requested_at,reminder_sent_at,escalated_at').eq('org_id', orgId).in('run_id', runIds)
      const sent = new Map<string, Row>()
      for (const row of (existing ?? []) as Row[]) sent.set(`${row.run_id}|${new Date(String(row.requested_at)).getTime()}`, row)

      const reminders: Array<{ runId: string; at: string; waited: number }> = []
      const escalations: Array<{ runId: string; at: string; waited: number }> = []
      for (const runId of runIds) {
        const at = requestedAt.get(runId)
        if (!at) continue
        const prior = sent.get(`${runId}|${new Date(at).getTime()}`)
        const action = decideApprovalAlert({ requestedAt: new Date(at), now, settings, reminderSent: Boolean(prior?.reminder_sent_at), escalated: Boolean(prior?.escalated_at) })
        const waited = (now.getTime() - new Date(at).getTime()) / 60_000
        if (action === 'remind' && await claim(orgId, runId, at, 'reminder_sent_at', now.toISOString())) reminders.push({ runId, at, waited })
        if (action === 'escalate' && await claim(orgId, runId, at, 'escalated_at', now.toISOString())) escalations.push({ runId, at, waited })
      }
      if (reminders.length === 0 && escalations.length === 0) continue

      const approvers = await loadApprovers(orgId)
      const backup = settings.backupApproverId ? approvers.find(person => person.userId === settings.backupApproverId) : undefined
      const plans: Array<{ kind: 'remind' | 'escalate'; items: typeof reminders; to: Recipient[]; backup: boolean; column: 'reminder_sent_at' | 'escalated_at' }> = []
      if (reminders.length) plans.push({ kind: 'remind', items: reminders, to: approvers, backup: false, column: 'reminder_sent_at' })
      if (escalations.length) plans.push({ kind: 'escalate', items: escalations, to: backup ? [backup] : approvers, backup: Boolean(backup), column: 'escalated_at' })
      for (const plan of plans) {
        const email = buildApprovalAlertEmail(plan.kind, plan.items.length, Math.max(...plan.items.map(item => item.waited)), deps.appUrl, plan.backup)
        let delivered = 0
        for (const person of plan.to) {
          let ok = false
          try { ok = await deps.send({ to: person.email, ...email }, deps.apiKey, deps.from) } catch { ok = false }
          if (ok) delivered += 1
        }
        // Nobody could be reached: let the next sweep try again instead of marking it as sent.
        if (delivered === 0) { for (const item of plan.items) await release(item.runId, item.at, plan.column); continue }
        result.emails += delivered
        if (plan.kind === 'remind') result.reminded += plan.items.length
        else result.escalated += plan.items.length
      }
    } catch (failure) {
      logger.error({ orgId, error: failure instanceof Error ? failure.message : 'unknown' }, 'Office approval alerts failed for one organization')
    }
  }
  if (result.reminded || result.escalated) logger.info({ reminded: result.reminded, escalated: result.escalated, emails: result.emails }, 'Office approval alerts sent')
  return result
}
