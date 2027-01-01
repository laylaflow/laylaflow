// ===== Virtual Office tasks — pure rules (no database, no network) =====

export const TASK_STATUSES = ['todo', 'accepted', 'in_progress', 'blocked', 'awaiting_approval', 'completed', 'failed', 'cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set(['completed', 'cancelled'])
export const MAX_ARTIFACTS = 20
export const MAX_TASK_TITLE = 200
export const MAX_TASK_TEXT = 4000

/** Which statuses a task may move to from each status. `failed` can be sent back to `todo` to retry. */
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  todo: ['accepted', 'in_progress', 'blocked', 'cancelled'],
  accepted: ['in_progress', 'blocked', 'cancelled'],
  in_progress: ['blocked', 'awaiting_approval', 'completed', 'failed', 'cancelled'],
  blocked: ['in_progress', 'failed', 'cancelled'],
  awaiting_approval: ['in_progress', 'completed', 'failed', 'cancelled'],
  completed: [],
  failed: ['todo', 'cancelled'],
  cancelled: [],
}

export type TaskAction = 'accept' | 'start' | 'block' | 'unblock' | 'request_approval' | 'return_to_work' | 'complete' | 'fail' | 'retry' | 'cancel'

export const ACTION_TARGET: Readonly<Record<TaskAction, TaskStatus>> = {
  accept: 'accepted', start: 'in_progress', block: 'blocked', unblock: 'in_progress', request_approval: 'awaiting_approval',
  return_to_work: 'in_progress', complete: 'completed', fail: 'failed', retry: 'todo', cancel: 'cancelled',
}
/** Actions that must say why. */
export const REASON_REQUIRED: ReadonlySet<TaskAction> = new Set(['block', 'fail', 'cancel'])

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to)
}

export type TaskArtifact =
  | { kind: 'text'; name: string; content: string }
  | { kind: 'link'; name: string; url: string }
  | { kind: 'run_output'; name: string; runId: string }

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string }

export function checkText(raw: unknown, label: string, max: number, required: boolean): Checked<string> {
  if (raw === undefined || raw === null) return required ? { ok: false, message: `${label} is required.` } : { ok: true, value: '' }
  if (typeof raw !== 'string') return { ok: false, message: `${label} must be text.` }
  const value = raw.trim()
  if (required && value.length === 0) return { ok: false, message: `${label} is required.` }
  if (value.length > max) return { ok: false, message: `${label} must be at most ${max} characters.` }
  return { ok: true, value }
}

export function checkPriority(raw: unknown): Checked<TaskPriority> {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: 'normal' }
  return typeof raw === 'string' && (TASK_PRIORITIES as readonly string[]).includes(raw) ? { ok: true, value: raw as TaskPriority } : { ok: false, message: 'Priority must be low, normal, high or urgent.' }
}

export function checkDueAt(raw: unknown, now = Date.now()): Checked<string | null> {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null }
  if (typeof raw !== 'string') return { ok: false, message: 'The deadline must be a date.' }
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return { ok: false, message: 'The deadline is not a valid date.' }
  if (ms < now - 60_000) return { ok: false, message: 'The deadline is in the past.' }
  if (ms > now + 5 * 365 * 24 * 3600 * 1000) return { ok: false, message: 'The deadline is too far away.' }
  return { ok: true, value: new Date(ms).toISOString() }
}

/** Artifacts are plain text, an https link, or a reference to a run in this organization (checked by the caller). */
export function checkArtifact(raw: unknown): Checked<TaskArtifact> {
  if (!raw || typeof raw !== 'object') return { ok: false, message: 'The artifact is not valid.' }
  const input = raw as Record<string, unknown>
  const name = checkText(input.name, 'The artifact name', 120, true)
  if (!name.ok) return name
  if (input.kind === 'text') {
    const content = checkText(input.content, 'The artifact text', 8000, true)
    return content.ok ? { ok: true, value: { kind: 'text', name: name.value, content: content.value } } : content
  }
  if (input.kind === 'link') {
    if (typeof input.url !== 'string' || input.url.length > 2000) return { ok: false, message: 'The artifact link is not valid.' }
    let parsed: URL
    try { parsed = new URL(input.url) } catch { return { ok: false, message: 'The artifact link is not valid.' } }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return { ok: false, message: 'Artifact links must be https links without credentials.' }
    return { ok: true, value: { kind: 'link', name: name.value, url: parsed.toString() } }
  }
  if (input.kind === 'run_output') {
    if (typeof input.runId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(input.runId)) return { ok: false, message: 'The run id is not valid.' }
    return { ok: true, value: { kind: 'run_output', name: name.value, runId: input.runId } }
  }
  return { ok: false, message: 'The artifact kind must be text, link or run_output.' }
}

export type RunStatus = 'running' | 'waiting_approval' | 'completed' | 'rejected' | 'failed'

/**
 * What a linked run's status means for its task. Returns the status the task should move to, or null when it should
 * stay (a human decision such as cancelled/blocked is never overridden, and a move that is not allowed is skipped).
 */
export function statusFromRun(task: TaskStatus, run: RunStatus): TaskStatus | null {
  if (TERMINAL_TASK_STATUSES.has(task) || task === 'blocked' || task === 'failed') return null
  const target: TaskStatus = run === 'running' ? 'in_progress' : run === 'waiting_approval' ? 'awaiting_approval' : run === 'completed' ? 'completed' : 'failed'
  if (target === task) return null
  return canTransition(task, target) ? target : task === 'todo' || task === 'accepted' ? (canTransition('in_progress', target) ? target : null) : null
}

export function isOverdue(status: TaskStatus, dueAt: string | null, now = Date.now()): boolean {
  return dueAt !== null && !TERMINAL_TASK_STATUSES.has(status) && Date.parse(dueAt) < now
}

export interface TaskCounts { active: number; blocked: number; awaiting_approval: number; completed: number; failed: number; overdue: number; escalated: number }
export function countTasks(tasks: Array<{ status: TaskStatus; dueAt: string | null; escalatedAt: string | null }>, now = Date.now()): TaskCounts {
  const counts: TaskCounts = { active: 0, blocked: 0, awaiting_approval: 0, completed: 0, failed: 0, overdue: 0, escalated: 0 }
  for (const t of tasks) {
    if (t.status === 'blocked') counts.blocked++
    else if (t.status === 'awaiting_approval') counts.awaiting_approval++
    else if (t.status === 'completed') counts.completed++
    else if (t.status === 'failed') counts.failed++
    if (!TERMINAL_TASK_STATUSES.has(t.status) && t.status !== 'failed') counts.active++
    if (isOverdue(t.status, t.dueAt, now)) counts.overdue++
    if (t.escalatedAt && !TERMINAL_TASK_STATUSES.has(t.status)) counts.escalated++
  }
  return counts
}
