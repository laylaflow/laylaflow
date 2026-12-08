/**
 * Pure rules for approval escalation. No database, no clock: the caller passes `now`.
 *
 * A role's escalationRules say what happens when an approval waits too long:
 *   - pause_and_remind: flag the proposal overdue and notify (the proposal stays pending).
 *   - auto_fail: expire the proposal so the action never runs.
 * `auto_approve` is deliberately not supported. Approving a real-world action because nobody
 * answered defeats the purpose of an approval, so a stored `auto_approve` is treated as a reminder.
 */

export type EscalationAction = 'none' | 'remind' | 'expire'

export interface NormalizedEscalation {
  timeoutHours: number
  onTimeout: 'pause_and_remind' | 'auto_fail'
  notifyEmail: boolean
}

export const MAX_ESCALATION_HOURS = 168

/** Null when the role has no usable timeout, which means "never escalate". */
export function normalizeEscalation(raw: unknown): NormalizedEscalation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rules = raw as Record<string, unknown>
  const hours = rules.timeoutHours
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > MAX_ESCALATION_HOURS) return null
  const channels = Array.isArray(rules.notifyVia) ? rules.notifyVia.filter((item): item is string => typeof item === 'string') : []
  return {
    timeoutHours: hours,
    onTimeout: rules.onTimeout === 'auto_fail' ? 'auto_fail' : 'pause_and_remind',
    notifyEmail: channels.some(channel => channel.trim().toLowerCase() === 'email'),
  }
}

export function escalationDueAt(createdAt: string | Date, escalation: NormalizedEscalation): number {
  return new Date(createdAt).getTime() + escalation.timeoutHours * 3_600_000
}

export function decideEscalation(params: {
  status: string
  createdAt: string | Date
  escalatedAt: string | Date | null | undefined
  escalation: NormalizedEscalation | null
  now: Date
}): EscalationAction {
  if (!params.escalation) return 'none'
  if (params.status !== 'pending' || params.escalatedAt) return 'none'
  const due = escalationDueAt(params.createdAt, params.escalation)
  if (!Number.isFinite(due) || params.now.getTime() < due) return 'none'
  return params.escalation.onTimeout === 'auto_fail' ? 'expire' : 'remind'
}

/** Plain-text only: model-written titles are never placed in HTML. */
export function reminderEmailText(params: { title: string; roleName: string; waitedHours: number; appUrl: string }): { subject: string; text: string } {
  const title = params.title.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, 120) || 'An action'
  return {
    subject: `Approval waiting: ${title}`,
    text: `${params.roleName} has been waiting ${params.waitedHours} hour${params.waitedHours === 1 ? '' : 's'} for your approval.\n\n"${title}"\n\nOpen the Virtual Office to approve or reject it:\n${params.appUrl}\n`,
  }
}
