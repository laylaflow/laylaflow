// ===== Virtual Office — when a waiting approval is reminded about or escalated (pure, client-safe) =====
//
//   waiting less than the reminder time      nothing
//   waiting the reminder time                remind the owners and admins, once
//   waiting the escalation time              escalate to the named backup (or all owners and admins if none), once
// An escalation that is due also covers the reminder, so a late sweep sends one email, not two.

export const DEFAULT_REMIND_AFTER_MINUTES = 60
export const DEFAULT_ESCALATE_AFTER_MINUTES = 240
export const MIN_REMIND_MINUTES = 5
export const MIN_ESCALATE_MINUTES = 10
export const MAX_ALERT_MINUTES = 10_080

export interface ApprovalAlertSettings {
  backupApproverId: string | null
  remindAfterMinutes: number
  escalateAfterMinutes: number
  /** When on, two different owners or admins must approve before anything is sent. */
  requireTwoApprovers: boolean
}

export const DEFAULT_APPROVAL_SETTINGS: ApprovalAlertSettings = {
  backupApproverId: null,
  remindAfterMinutes: DEFAULT_REMIND_AFTER_MINUTES,
  escalateAfterMinutes: DEFAULT_ESCALATE_AFTER_MINUTES,
  requireTwoApprovers: false,
}

export type ApprovalAlertAction = 'none' | 'remind' | 'escalate'

export function decideApprovalAlert(input: {
  requestedAt: Date
  now: Date
  settings: Pick<ApprovalAlertSettings, 'remindAfterMinutes' | 'escalateAfterMinutes'>
  reminderSent: boolean
  escalated: boolean
}): ApprovalAlertAction {
  const waitedMinutes = (input.now.getTime() - input.requestedAt.getTime()) / 60_000
  if (!input.escalated && waitedMinutes >= input.settings.escalateAfterMinutes) return 'escalate'
  if (!input.reminderSent && !input.escalated && waitedMinutes >= input.settings.remindAfterMinutes) return 'remind'
  return 'none'
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Clean settings from a request. Returns an error sentence the owner can read, or the settings. */
export function parseApprovalSettings(input: unknown): { ok: true; settings: ApprovalAlertSettings } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'Send the approval settings as an object.' }
  const { backupApproverId, remindAfterMinutes, escalateAfterMinutes, requireTwoApprovers } = input as Record<string, unknown>
  if (requireTwoApprovers !== undefined && typeof requireTwoApprovers !== 'boolean') return { ok: false, message: 'Two-person approval must be on or off.' }
  if (backupApproverId !== null && (typeof backupApproverId !== 'string' || !UUID.test(backupApproverId))) return { ok: false, message: 'Choose the backup approver from your owners and admins, or none.' }
  const whole = (value: unknown) => typeof value === 'number' && Number.isInteger(value)
  if (!whole(remindAfterMinutes) || (remindAfterMinutes as number) < MIN_REMIND_MINUTES || (remindAfterMinutes as number) > MAX_ALERT_MINUTES) return { ok: false, message: `Remind after must be a whole number of minutes from ${MIN_REMIND_MINUTES} to ${MAX_ALERT_MINUTES}.` }
  if (!whole(escalateAfterMinutes) || (escalateAfterMinutes as number) < MIN_ESCALATE_MINUTES || (escalateAfterMinutes as number) > MAX_ALERT_MINUTES) return { ok: false, message: `Escalate after must be a whole number of minutes from ${MIN_ESCALATE_MINUTES} to ${MAX_ALERT_MINUTES}.` }
  if ((escalateAfterMinutes as number) <= (remindAfterMinutes as number)) return { ok: false, message: 'Escalation must come after the reminder.' }
  return { ok: true, settings: { backupApproverId: backupApproverId as string | null, remindAfterMinutes: remindAfterMinutes as number, escalateAfterMinutes: escalateAfterMinutes as number, requireTwoApprovers: requireTwoApprovers === true } }
}

export function waitedLabel(minutes: number): string {
  const whole = Math.max(1, Math.floor(minutes))
  if (whole < 60) return `${whole} minute${whole === 1 ? '' : 's'}`
  const hours = Math.floor(whole / 60)
  return `${hours} hour${hours === 1 ? '' : 's'}`
}

/** Email text for an alert. Counts and a link only: nothing from the request itself is put in an email. */
export function buildApprovalAlertEmail(kind: 'remind' | 'escalate', count: number, longestWaitMinutes: number, appUrl: string, backup: boolean): { subject: string; text: string; html: string } {
  const safeCount = Math.max(1, Math.min(9999, Math.floor(count)))
  const noun = safeCount === 1 ? 'approval is' : 'approvals are'
  const waited = waitedLabel(longestWaitMinutes)
  const link = appUrl.replace(/\/+$/, '')
  const lead = kind === 'escalate'
    ? `${safeCount} Virtual Office ${noun} still waiting for a decision after ${waited}.${backup ? ' You are the backup approver.' : ''}`
    : `${safeCount} Virtual Office ${noun} waiting for a decision (the longest for ${waited}).`
  const text = `${lead}\n\nNothing is sent or changed until a person approves. An approval that waits 72 hours expires.\n\nOpen LaylaFlow to decide: ${link}`
  const html = `<p>${lead}</p><p>Nothing is sent or changed until a person approves. An approval that waits 72 hours expires.</p><p><a href="${link}">Open LaylaFlow</a></p>`
  return { subject: kind === 'escalate' ? `Still waiting: ${safeCount} ${noun} not decided` : `${safeCount} ${noun} waiting for you`, text, html }
}
