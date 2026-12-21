import { createHash } from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSecrets } from '@/lib/redaction'
import { validateTypedValue, validateVariableKey, validateVariableValue, VARIABLE_MAX_DESCRIPTION_LENGTH, type VariableType } from '@/lib/org-variables'
import { nextCronOccurrence } from '@/services/cron'
import { SECRET_NAME } from '@/services/mcp-platform-tools'
import { listOrgVariables, upsertOrgVariable } from '@/services/org-variables'

/**
 * LayPilot safe actions: pause a workflow, set a plain organization variable, change or turn off a schedule.
 *
 * "Safe" means each one is small, visible on a confirmation card and easy to put back, and none of them can
 * publish, delete, spend money or touch a secret. Every action is the same change a person would make in the app,
 * made through the same data paths, only after that person presses Confirm on a card that says exactly what changes.
 *
 * Each action has two halves. `prepare*` runs when LayPilot proposes: it checks the request and describes it, and
 * returns what the signed token must carry. `run*` runs when the person confirms: it re-reads the current state and
 * refuses if anything the card described has moved, so a stale card can never change something new.
 */

export class SafeActionError extends Error {
  constructor(message: string, readonly code: 'INVALID' | 'NOT_FOUND' | 'CONFLICT' | 'UNAVAILABLE') {
    super(message)
    this.name = 'SafeActionError'
  }
}

export interface ScheduleState { cron: string; timezone: string; enabled: boolean }
export interface ScheduleRecord extends ScheduleState { id: string; workflowId: string; workflowName: string; workflowActive: boolean; workflowValid: boolean }
export interface VariableState { value: string; type: VariableType; description: string; isSecret: boolean }

export interface SafeActionDeps {
  /** Turn a workflow off. Resolves false when the workflow is not in the organization. */
  pauseWorkflow(orgId: string, userId: string, workflowId: string): Promise<boolean>
  /** The organization-wide ("all environments") value of a variable, or null. */
  getVariable(orgId: string, key: string): Promise<VariableState | null>
  saveVariable(orgId: string, userId: string, v: { key: string; value: string; description: string; type: VariableType }): Promise<{ ok: true } | { ok: false; reason: string }>
  getSchedule(orgId: string, scheduleId: string): Promise<ScheduleRecord | null>
  saveSchedule(orgId: string, scheduleId: string, v: ScheduleState & { nextRunAt: string | null }): Promise<boolean>
}

export const realSafeActionDeps: SafeActionDeps = {
  async pauseWorkflow(orgId, userId, workflowId) {
    const { data: projects, error: projectError } = await supabaseAdmin.from(TABLES.projects).select('id').eq('org_id', orgId)
    if (projectError) throw new Error('project lookup failed')
    const ids = (projects ?? []).map(p => String((p as { id: unknown }).id))
    if (ids.length === 0) return false
    const { data: row, error: rowError } = await supabaseAdmin.from(TABLES.workflows).select('id').eq('id', workflowId).in('project_id', ids).maybeSingle()
    if (rowError) throw new Error('workflow lookup failed')
    if (!row) return false
    // The same call the workflow page makes to turn a workflow off.
    const { error } = await supabaseAdmin.rpc('update_workflow_metadata', { p_workflow_id: workflowId, p_actor_user_id: userId, p_name: null, p_description: null, p_is_active: false })
    if (error) throw new Error('pause failed')
    return true
  },
  async getVariable(orgId, key) {
    const row = (await listOrgVariables(orgId)).find(v => v.key === key && v.environment === 'all')
    return row ? { value: row.is_secret ? '' : row.value, type: row.type, description: row.description, isSecret: Boolean(row.is_secret) } : null
  },
  async saveVariable(orgId, userId, v) {
    return upsertOrgVariable(orgId, userId, { key: v.key, value: v.value, description: v.description, type: v.type, environment: 'all', secret: false })
  },
  async getSchedule(orgId, scheduleId) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules).select('id,workflow_id,cron,timezone,enabled').eq('id', scheduleId).eq('org_id', orgId).maybeSingle()
    if (error) throw new Error('schedule lookup failed')
    if (!data) return null
    const s = data as Record<string, unknown>
    const { data: wf, error: wfError } = await supabaseAdmin.from(TABLES.workflows).select('name,is_active,is_valid').eq('id', s.workflow_id as string).maybeSingle()
    if (wfError) throw new Error('workflow lookup failed')
    const w = wf as Record<string, unknown> | null
    return { id: String(s.id), workflowId: String(s.workflow_id), workflowName: String(w?.name ?? ''), workflowActive: w?.is_active === true, workflowValid: w?.is_valid === true, cron: String(s.cron), timezone: String(s.timezone ?? 'UTC'), enabled: s.enabled === true }
  },
  async saveSchedule(orgId, scheduleId, v) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_schedules)
      .update({ cron: v.cron, timezone: v.timezone, enabled: v.enabled, next_run_at: v.nextRunAt }).eq('id', scheduleId).eq('org_id', orgId).select('id').maybeSingle()
    if (error) throw new Error('schedule update failed')
    return Boolean(data)
  },
}

/** What a proposal hands back: the fields the signed token must carry, and the words for the confirmation card. */
export interface Prepared<T> { token: T; title: string; summary: string; steps: string[]; warnings: string[] }

const MIN_SCHEDULE_GAP_MS = 5 * 60_000
const VARIABLE_TYPES_OFFERED: readonly VariableType[] = ['text', 'number', 'boolean', 'url']

export function fingerprint(value: string | null): string {
  return value === null ? 'none' : createHash('sha256').update(value).digest('hex').slice(0, 16)
}

// ─── Pause a workflow ──────────────────────────────────────────────────────────────

export interface PauseToken { workflowId: string; projectId: string }

export function preparePause(workflow: { id: string; name: string; projectId: string; isActive: boolean }, reason?: string): Prepared<PauseToken> {
  if (!workflow.isActive) throw new SafeActionError(`"${workflow.name}" is already off, so there is nothing to pause.`, 'CONFLICT')
  return {
    token: { workflowId: workflow.id, projectId: workflow.projectId },
    title: `Pause "${workflow.name}"`,
    summary: reason?.trim() || 'Turn this workflow off.',
    steps: ['Schedules, webhooks and other triggers stop starting new runs.', 'Nothing is deleted. A person can turn it back on from the workflow page.'],
    warnings: [],
  }
}

// ─── Set an organization variable ──────────────────────────────────────────────────

export interface VariableToken { key: string; value: string; description: string; type: VariableType; overwrite: boolean; beforeHash: string }

export interface VariableRequest { key: unknown; value: unknown; description?: unknown; type?: unknown; overwrite?: unknown }

/** Throws SafeActionError with a sentence the model can act on. `existing` is the current "all environments" value, if any. */
export function validateVariableRequest(raw: VariableRequest, existing: VariableState | null): VariableToken & { created: boolean } {
  const key = validateVariableKey(raw.key)
  if (!key.ok) throw new SafeActionError(key.reason, 'INVALID')
  const value = validateVariableValue(raw.value)
  if (!value.ok) throw new SafeActionError(value.reason, 'INVALID')
  if (SECRET_NAME.test(key.key)) throw new SafeActionError('That name looks like a secret. Secrets are added by a person on the Connections page, never by LayPilot.', 'INVALID')
  if (value.value !== '' && redactSecrets(value.value) !== value.value) throw new SafeActionError('That value looks like a secret. Secrets are added by a person on the Connections page, never by LayPilot.', 'INVALID')
  if (existing?.isSecret) throw new SafeActionError(`${key.key} is stored as a secret. LayPilot never changes secrets.`, 'INVALID')
  const type = raw.type === undefined || raw.type === '' ? (existing?.type && VARIABLE_TYPES_OFFERED.includes(existing.type) ? existing.type : 'text') : raw.type
  if (typeof type !== 'string' || !(VARIABLE_TYPES_OFFERED as readonly string[]).includes(type)) throw new SafeActionError('The type must be text, number, boolean or url.', 'INVALID')
  const typed = validateTypedValue(type as VariableType, value.value)
  if (!typed.ok) throw new SafeActionError(typed.reason, 'INVALID')
  const overwrite = raw.overwrite === true
  if (existing && !overwrite) throw new SafeActionError(`The variable ${key.key} already exists. Workflows that use it will see the new value, so ask the person first and set overwrite to true only if they agree.`, 'CONFLICT')
  const description = (typeof raw.description === 'string' ? raw.description : existing?.description ?? '').slice(0, VARIABLE_MAX_DESCRIPTION_LENGTH)
  return { key: key.key, value: value.value, description, type: type as VariableType, overwrite, beforeHash: fingerprint(existing ? existing.value : null), created: !existing }
}

export function prepareVariable(raw: VariableRequest, existing: VariableState | null): Prepared<VariableToken> {
  const v = validateVariableRequest(raw, existing)
  const shown = (text: string) => (text.length > 80 ? `${text.slice(0, 80)}…` : text)
  const { created, ...token } = v
  return {
    token,
    title: created ? `Create variable ${v.key}` : `Change variable ${v.key}`,
    summary: created ? 'Add a new organization variable.' : 'Change an existing organization variable.',
    steps: [created ? `${v.key} = "${shown(v.value)}"` : `${v.key}: "${shown(existing!.value)}" becomes "${shown(v.value)}"`, 'Use it in any workflow as {{vars.' + v.key + '}}.'],
    warnings: created ? [] : ['Workflows that use this variable will see the new value from their next run.'],
  }
}

// ─── Change or turn off a schedule ─────────────────────────────────────────────────

export interface ScheduleToken { scheduleId: string; workflowId: string; before: ScheduleState; after: ScheduleState }

export interface ScheduleRequest { cron?: unknown; timezone?: unknown; enabled?: unknown }

function checkCron(cron: string, timezone: string): { next: Date } {
  if (cron.trim().split(/\s+/).length !== 5 || cron.length > 120) throw new SafeActionError('A schedule needs a cron expression with exactly 5 fields, for example "0 9 * * 1-5".', 'INVALID')
  let next: Date
  let following: Date
  try {
    next = nextCronOccurrence(cron, timezone)
    following = nextCronOccurrence(cron, timezone, new Date(next.getTime() + 1000))
  } catch {
    throw new SafeActionError('That cron expression or timezone is not valid.', 'INVALID')
  }
  if (following.getTime() - next.getTime() < MIN_SCHEDULE_GAP_MS) throw new SafeActionError('LayPilot does not set schedules more often than every 5 minutes. A person can set a faster one in the app.', 'INVALID')
  return { next }
}

export function describeNextRun(cron: string, timezone: string): string {
  const { next } = checkCron(cron, timezone)
  return `${next.toISOString().replace('T', ' ').slice(0, 16)} UTC`
}

/** The state after the change, validated. Enabling needs an active, valid workflow, as the Schedules page requires. */
export function resolveScheduleChange(current: ScheduleRecord, raw: ScheduleRequest): ScheduleState {
  const cron = raw.cron === undefined ? current.cron : raw.cron
  const timezone = raw.timezone === undefined ? current.timezone : raw.timezone
  const enabled = raw.enabled === undefined ? current.enabled : raw.enabled
  if (typeof cron !== 'string' || typeof timezone !== 'string' || typeof enabled !== 'boolean' || timezone.length < 1 || timezone.length > 80) throw new SafeActionError('cron and timezone must be text and enabled must be true or false.', 'INVALID')
  const after = { cron: cron.trim(), timezone, enabled }
  if (after.cron === current.cron && after.timezone === current.timezone && after.enabled === current.enabled) throw new SafeActionError('That is already how the schedule is set.', 'CONFLICT')
  if (after.enabled) {
    checkCron(after.cron, after.timezone)
    if (!current.workflowActive || !current.workflowValid) throw new SafeActionError(`"${current.workflowName}" is not active and valid, so its schedule cannot be turned on. A person has to publish the workflow first.`, 'CONFLICT')
  } else if (after.cron !== current.cron || after.timezone !== current.timezone) {
    checkCron(after.cron, after.timezone)
  }
  return after
}

export function prepareSchedule(current: ScheduleRecord, raw: ScheduleRequest): Prepared<ScheduleToken> {
  const after = resolveScheduleChange(current, raw)
  const steps: string[] = []
  if (after.enabled !== current.enabled) steps.push(after.enabled ? 'Turn the schedule on.' : 'Turn the schedule off. It stops starting runs.')
  if (after.cron !== current.cron) steps.push(`Time pattern: ${current.cron} becomes ${after.cron}`)
  if (after.timezone !== current.timezone) steps.push(`Timezone: ${current.timezone} becomes ${after.timezone}`)
  if (after.enabled) steps.push(`Next run: ${describeNextRun(after.cron, after.timezone)}`)
  const warnings = after.enabled && !current.enabled ? ['This starts automatic runs of a live workflow.'] : after.enabled && current.enabled ? ['Runs will follow the new time from now on.'] : []
  return {
    token: { scheduleId: current.id, workflowId: current.workflowId, before: { cron: current.cron, timezone: current.timezone, enabled: current.enabled }, after },
    title: after.enabled === false && current.enabled ? `Turn off the schedule of "${current.workflowName}"` : `Change the schedule of "${current.workflowName}"`,
    summary: after.enabled === false && current.enabled ? 'Stop this workflow from running on a schedule.' : 'Change when this workflow runs by itself.',
    steps, warnings,
  }
}

// ─── Confirm-time execution ────────────────────────────────────────────────────────

export type SafeActionResult =
  | { kind: 'pause_workflow'; workflowId: string; alreadyOff: boolean }
  | { kind: 'set_variable'; key: string; created: boolean }
  | { kind: 'update_schedule'; scheduleId: string; workflowId: string; enabled: boolean; cron: string; timezone: string; nextRunAt: string | null }

function sameSchedule(a: ScheduleState, b: ScheduleState): boolean {
  return a.cron === b.cron && a.timezone === b.timezone && a.enabled === b.enabled
}

export async function runPause(token: PauseToken, orgId: string, userId: string, deps: SafeActionDeps, isActive: boolean | null): Promise<SafeActionResult> {
  if (isActive === null) throw new SafeActionError('That workflow no longer exists in this workspace.', 'NOT_FOUND')
  if (!isActive) return { kind: 'pause_workflow', workflowId: token.workflowId, alreadyOff: true }
  let done: boolean
  try { done = await deps.pauseWorkflow(orgId, userId, token.workflowId) } catch { throw new SafeActionError('Could not pause the workflow. Try again.', 'UNAVAILABLE') }
  if (!done) throw new SafeActionError('That workflow no longer exists in this workspace.', 'NOT_FOUND')
  return { kind: 'pause_workflow', workflowId: token.workflowId, alreadyOff: false }
}

export async function runVariable(token: VariableToken, orgId: string, userId: string, deps: SafeActionDeps): Promise<SafeActionResult> {
  let existing: VariableState | null
  try { existing = await deps.getVariable(orgId, token.key) } catch { throw new SafeActionError('Could not read the variable. Try again.', 'UNAVAILABLE') }
  // Pressing Confirm twice, or a retry after a timeout, finds the value already in place: that is success, not a conflict.
  if (existing && !existing.isSecret && existing.value === token.value && existing.type === token.type) return { kind: 'set_variable', key: token.key, created: false }
  if (fingerprint(existing ? existing.value : null) !== token.beforeHash) throw new SafeActionError(`${token.key} was changed by someone else after LayPilot looked at it, so nothing was saved. Ask LayPilot again.`, 'CONFLICT')
  let checked: ReturnType<typeof validateVariableRequest>
  try { checked = validateVariableRequest({ key: token.key, value: token.value, description: token.description, type: token.type, overwrite: token.overwrite }, existing) } catch (error) {
    if (error instanceof SafeActionError) throw error
    throw new SafeActionError('The variable is not valid.', 'INVALID')
  }
  let saved: { ok: true } | { ok: false; reason: string }
  try { saved = await deps.saveVariable(orgId, userId, { key: checked.key, value: checked.value, description: checked.description, type: checked.type }) } catch { throw new SafeActionError('Could not save the variable. Try again.', 'UNAVAILABLE') }
  if (!saved.ok) throw new SafeActionError(saved.reason, 'INVALID')
  return { kind: 'set_variable', key: checked.key, created: checked.created }
}

export async function runSchedule(token: ScheduleToken, orgId: string, deps: SafeActionDeps): Promise<SafeActionResult> {
  let current: ScheduleRecord | null
  try { current = await deps.getSchedule(orgId, token.scheduleId) } catch { throw new SafeActionError('Could not read the schedule. Try again.', 'UNAVAILABLE') }
  if (!current || current.workflowId !== token.workflowId) throw new SafeActionError('That schedule no longer exists in this workspace.', 'NOT_FOUND')
  const result = (nextRunAt: string | null): SafeActionResult => ({ kind: 'update_schedule', scheduleId: current!.id, workflowId: current!.workflowId, ...token.after, nextRunAt })
  if (sameSchedule(current, token.after)) return result(token.after.enabled ? checkCron(token.after.cron, token.after.timezone).next.toISOString() : null)
  if (!sameSchedule(current, token.before)) throw new SafeActionError('The schedule was changed by someone else after LayPilot looked at it, so nothing was saved. Ask LayPilot again.', 'CONFLICT')
  const after = resolveScheduleChange(current, token.after)
  const nextRunAt = after.enabled ? checkCron(after.cron, after.timezone).next.toISOString() : null
  let saved: boolean
  try { saved = await deps.saveSchedule(orgId, current.id, { ...after, nextRunAt }) } catch { throw new SafeActionError('Could not save the schedule. Try again.', 'UNAVAILABLE') }
  if (!saved) throw new SafeActionError('That schedule no longer exists in this workspace.', 'NOT_FOUND')
  return result(nextRunAt)
}
