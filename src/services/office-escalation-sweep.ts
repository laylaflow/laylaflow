/**
 * Office escalation sweep: applies each role's escalation rules to approvals that have waited too long.
 *
 * Safe to run on several workers at once. Every change is a single conditional UPDATE
 * (still pending, not yet escalated), so one proposal is escalated at most once and a proposal
 * a reviewer decides at the same moment is never overwritten. It never approves anything.
 * Never throws: a failed pass is logged and tried again on the next tick.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { decideEscalation, normalizeEscalation, reminderEmailText } from '@/lib/office-escalation'

const SWEEP_INTERVAL_MS = 5 * 60 * 1000
const BATCH = 200
const MAX_RECIPIENTS = 10
const RESEND_URL = 'https://api.resend.com/emails'

let timer: ReturnType<typeof setInterval> | null = null
let running = false

export interface EscalationSweepResult { reminded: number; expired: number; failed: boolean }

export function startOfficeEscalationSweep(): void {
  void sweepOfficeEscalations()
  timer = setInterval(() => { void sweepOfficeEscalations() }, SWEEP_INTERVAL_MS)
  if (timer.unref) timer.unref()
  logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'Office escalation sweep started')
}

export function stopOfficeEscalationSweep(): void {
  if (timer) { clearInterval(timer); timer = null; logger.info('Office escalation sweep stopped') }
}

export async function sweepOfficeEscalations(now: Date = new Date()): Promise<EscalationSweepResult> {
  const result: EscalationSweepResult = { reminded: 0, expired: 0, failed: false }
  if (running) return result
  running = true
  try {
    const { data: proposals, error } = await supabaseAdmin.from('agent_action_proposals')
      .select('id, org_id, run_id, title, status, created_at, escalated_at')
      .eq('status', 'pending').is('escalated_at', null)
      .order('created_at', { ascending: true }).limit(BATCH)
    if (error) throw error
    if (!proposals?.length) return result

    const runIds = [...new Set(proposals.map(row => String(row.run_id)))]
    const { data: runs, error: runsError } = await supabaseAdmin.from('agent_runs')
      .select('id, office_role_id').in('id', runIds).not('office_role_id', 'is', null)
    if (runsError) throw runsError
    const roleIdByRun = new Map((runs || []).map(run => [String(run.id), String(run.office_role_id)]))
    const roleIds = [...new Set(roleIdByRun.values())]
    if (roleIds.length === 0) return result

    const { data: roles, error: rolesError } = await supabaseAdmin.from(TABLES.office_agent_roles)
      .select('id, org_id, name, escalation_rules').in('id', roleIds)
    if (rolesError) throw rolesError
    const rolesById = new Map((roles || []).map(role => [String(role.id), role]))

    for (const proposal of proposals) {
      const role = rolesById.get(roleIdByRun.get(String(proposal.run_id)) || '')
      // A role from another organization can never apply to this proposal.
      if (!role || String(role.org_id) !== String(proposal.org_id)) continue
      const escalation = normalizeEscalation(role.escalation_rules)
      const action = decideEscalation({ status: String(proposal.status), createdAt: String(proposal.created_at), escalatedAt: null, escalation, now })
      if (action === 'none' || !escalation) continue

      const stamp = now.toISOString()
      if (action === 'expire') {
        const { data: changed, error: updateError } = await supabaseAdmin.from('agent_action_proposals')
          .update({ status: 'expired', escalated_at: stamp, escalation_outcome: 'auto_failed', updated_at: stamp })
          .eq('id', proposal.id).eq('status', 'pending').eq('execution_status', 'not_started').is('escalated_at', null)
          .select('id')
        if (updateError) { logger.error({ error: updateError, proposalId: proposal.id }, 'Escalation could not expire a proposal'); result.failed = true; continue }
        if (changed?.length) result.expired++
        continue
      }

      const { data: changed, error: updateError } = await supabaseAdmin.from('agent_action_proposals')
        .update({ escalated_at: stamp, escalation_outcome: 'reminded', updated_at: stamp })
        .eq('id', proposal.id).eq('status', 'pending').is('escalated_at', null)
        .select('id')
      if (updateError) { logger.error({ error: updateError, proposalId: proposal.id }, 'Escalation could not flag a proposal'); result.failed = true; continue }
      if (!changed?.length) continue
      result.reminded++
      if (escalation.notifyEmail) {
        const waitedHours = Math.max(1, Math.round((now.getTime() - new Date(String(proposal.created_at)).getTime()) / 3_600_000))
        await sendReminderEmail({ orgId: String(proposal.org_id), title: String(proposal.title), roleName: String(role.name || 'An agent'), waitedHours })
      }
    }
    if (result.reminded + result.expired > 0) logger.info({ ...result }, 'Office escalation sweep applied rules')
    return result
  } catch (error) {
    logger.error({ error }, 'Office escalation sweep failed')
    return { ...result, failed: true }
  } finally {
    running = false
  }
}

/** Best-effort: the overdue flag is already stored, so a missing mail setup or a send failure loses nothing. */
async function sendReminderEmail(params: { orgId: string; title: string; roleName: string; waitedHours: number }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  const appUrl = process.env.NEXT_PUBLIC_APP_URL
  if (!apiKey || !from || !appUrl) return
  try {
    const { data: members } = await supabaseAdmin.from('organization_members')
      .select('email').eq('org_id', params.orgId).eq('status', 'active').in('role', ['owner', 'admin']).limit(MAX_RECIPIENTS)
    const recipients = (members || []).map(member => String(member.email || '')).filter(email => /^[^\s<>"',;]{1,64}@[^\s<>"',;]{1,255}$/.test(email))
    if (recipients.length === 0) return
    const { subject, text } = reminderEmailText({ title: params.title, roleName: params.roleName, waitedHours: params.waitedHours, appUrl })
    for (const recipient of recipients) {
      const response = await fetch(RESEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [recipient], subject, text }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) logger.warn({ status: response.status }, 'Escalation reminder email was not accepted')
    }
  } catch (error) {
    logger.warn({ error }, 'Escalation reminder email failed')
  }
}
