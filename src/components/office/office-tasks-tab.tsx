'use client'

// Office Tasks: work assigned to AI employees, with owner, deadline, acceptance criteria, status, artifacts,
// escalation and the live status of the run that executes it.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, Plus, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { AIEmployee } from '@/lib/office-types'
import { isOverdue, TASK_PRIORITIES, TASK_STATUSES, TERMINAL_TASK_STATUSES, type TaskAction, type TaskCounts, type TaskStatus } from '@/services/virtual-office/office-task-rules'
import type { OfficeTask, OfficeTaskEvent } from '@/services/virtual-office/office-tasks'

const STATUS_LABEL: Record<TaskStatus, string> = { todo: 'To do', accepted: 'Accepted', in_progress: 'In progress', blocked: 'Blocked', awaiting_approval: 'Awaiting approval', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' }
const STATUS_STYLE: Record<TaskStatus, string> = {
  todo: 'bg-slate-100 text-slate-700', accepted: 'bg-sky-100 text-sky-700', in_progress: 'bg-blue-100 text-blue-700', blocked: 'bg-amber-100 text-amber-800',
  awaiting_approval: 'bg-violet-100 text-violet-700', completed: 'bg-emerald-100 text-emerald-700', failed: 'bg-red-100 text-red-700', cancelled: 'bg-slate-100 text-slate-500',
}
const SELECT = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

/** Buttons offered per status, with whether each needs a typed reason (R) or result summary (S). */
const ACTIONS: Record<TaskStatus, Array<{ action: TaskAction; label: string; needs?: 'reason' | 'summary' }>> = {
  todo: [{ action: 'accept', label: 'Accept' }, { action: 'start', label: 'Start' }, { action: 'block', label: 'Block', needs: 'reason' }, { action: 'cancel', label: 'Cancel', needs: 'reason' }],
  accepted: [{ action: 'start', label: 'Start' }, { action: 'block', label: 'Block', needs: 'reason' }, { action: 'cancel', label: 'Cancel', needs: 'reason' }],
  in_progress: [{ action: 'request_approval', label: 'Request approval' }, { action: 'complete', label: 'Complete', needs: 'summary' }, { action: 'block', label: 'Block', needs: 'reason' }, { action: 'fail', label: 'Mark failed', needs: 'reason' }, { action: 'cancel', label: 'Cancel', needs: 'reason' }],
  blocked: [{ action: 'unblock', label: 'Unblock' }, { action: 'fail', label: 'Mark failed', needs: 'reason' }, { action: 'cancel', label: 'Cancel', needs: 'reason' }],
  awaiting_approval: [{ action: 'complete', label: 'Approve and complete', needs: 'summary' }, { action: 'return_to_work', label: 'Send back' }, { action: 'fail', label: 'Mark failed', needs: 'reason' }, { action: 'cancel', label: 'Cancel', needs: 'reason' }],
  failed: [{ action: 'retry', label: 'Retry' }, { action: 'cancel', label: 'Cancel', needs: 'reason' }],
  completed: [], cancelled: [],
}

const when = (value: string | null) => (value ? new Date(value).toLocaleString() : '—')

function TaskCard({ task, agents, canEdit, onChanged }: { task: OfficeTask; agents: AIEmployee[]; canEdit: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [events, setEvents] = useState<OfficeTaskEvent[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [artifactName, setArtifactName] = useState('')
  const [artifactBody, setArtifactBody] = useState('')

  const loadEvents = useCallback(async () => {
    try {
      const response = await api.get<{ events: OfficeTaskEvent[] }>(`/api/v1/virtual-office/tasks/${encodeURIComponent(task.id)}`)
      if (response.success !== false && response.data) setEvents(response.data.events)
    } catch { /* history is secondary; the card still works */ }
  }, [task.id])
  useEffect(() => { if (open) void loadEvents() }, [open, loadEvents, task.updatedAt])

  const send = async (body: Record<string, unknown>, clearNote = true) => {
    setBusy(true); setError('')
    try {
      const response = await api.patch(`/api/v1/virtual-office/tasks/${encodeURIComponent(task.id)}`, body)
      if (response.success === false) throw new Error(response.error || 'The change was not saved.')
      if (clearNote) setNote('')
      onChanged()
    } catch (failure) {
      setError(describeApiFailure(failure, 'The change was not saved.').message)
    } finally { setBusy(false) }
  }

  const overdue = isOverdue(task.status, task.dueAt)
  const finished = TERMINAL_TASK_STATUSES.has(task.status)
  const needsNote = ACTIONS[task.status].some(a => a.needs)
  const activeAgents = agents.filter(a => a.status === 'ACTIVE')

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <button type="button" className="flex w-full items-start justify-between gap-3 text-left" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          <div className="flex items-start gap-2">
            {open ? <ChevronDown className="mt-1 h-4 w-4" /> : <ChevronRight className="mt-1 h-4 w-4" />}
            <div>
              <p className="font-medium">{task.title}</p>
              <p className="text-xs text-muted-foreground">
                {task.assigneeName ? `Assigned to ${task.assigneeName}` : 'Unassigned'} · due {when(task.dueAt)} · priority {task.priority}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-1.5">
            {task.escalatedAt && !finished && <Badge className="bg-red-100 text-red-700">Escalated</Badge>}
            {overdue && <Badge className="bg-red-100 text-red-700">Overdue</Badge>}
            <Badge className={STATUS_STYLE[task.status]}>{STATUS_LABEL[task.status]}</Badge>
          </div>
        </button>

        {task.blockedReason && (task.status === 'blocked' || task.status === 'failed') && <p className="text-sm text-amber-800">Reason: {task.blockedReason}</p>}

        {open && (
          <div className="space-y-3 border-t pt-3 text-sm">
            {task.description && <p className="whitespace-pre-wrap">{task.description}</p>}
            {task.acceptanceCriteria && <div><p className="text-xs font-medium uppercase text-muted-foreground">Acceptance criteria</p><p className="whitespace-pre-wrap">{task.acceptanceCriteria}</p></div>}
            {task.escalationReason && <p className="text-red-700">Escalated: {task.escalationReason} ({when(task.escalatedAt)})</p>}
            {task.run && <p>Linked run <span className="font-mono text-xs">{task.runId}</span>: {task.run.workflowName || 'workflow'} is {task.run.status.replace(/_/g, ' ')} (stage {task.run.stage || 'n/a'}){task.run.error ? `. Error: ${task.run.error}` : ''}</p>}
            {task.resultSummary && <div><p className="text-xs font-medium uppercase text-muted-foreground">Result</p><p className="whitespace-pre-wrap">{task.resultSummary}</p></div>}

            {task.artifacts.length > 0 && (
              <div>
                <p className="text-xs font-medium uppercase text-muted-foreground">Artifacts</p>
                <ul className="list-disc pl-5">
                  {task.artifacts.map((a, i) => (
                    <li key={`${a.name}-${i}`}>
                      {a.kind === 'link' ? <a className="text-blue-600 underline" href={a.url} target="_blank" rel="noopener noreferrer">{a.name}</a> : a.kind === 'run_output' ? <span>{a.name} (run {a.runId})</span> : <span><strong>{a.name}:</strong> <span className="whitespace-pre-wrap">{a.content}</span></span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {canEdit && !finished && (
              <div className="space-y-2">
                {needsNote && <Textarea value={note} onChange={e => setNote(e.target.value)} placeholder="Reason, or result summary when completing" rows={2} maxLength={2000} aria-label="Reason or result summary" />}
                <div className="flex flex-wrap items-center gap-2">
                  {ACTIONS[task.status].map(a => (
                    <Button key={a.action} size="sm" variant={a.action === 'cancel' || a.action === 'fail' ? 'outline' : 'default'} disabled={busy || (a.needs !== undefined && note.trim().length === 0)}
                      onClick={() => void send({ action: a.action, ...(a.needs === 'summary' ? { resultSummary: note } : a.needs === 'reason' ? { reason: note } : {}) })}>
                      {a.label}
                    </Button>
                  ))}
                  <select className={SELECT} aria-label="Reassign" value={task.assigneeAgentId ?? ''} disabled={busy}
                    onChange={e => void send({ action: 'assign', agentId: e.target.value || null }, false)}>
                    <option value="">Unassigned</option>
                    {activeAgents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <Button size="sm" variant="outline" disabled={busy || note.trim().length === 0} onClick={() => void send({ action: 'escalate', reason: note })} title="Type the reason above first">
                    <AlertTriangle className="mr-1 h-3.5 w-3.5" /> Escalate
                  </Button>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <Input className="w-48" value={artifactName} onChange={e => setArtifactName(e.target.value)} placeholder="Artifact name" aria-label="Artifact name" maxLength={120} />
                  <Input className="min-w-[16rem] flex-1" value={artifactBody} onChange={e => setArtifactBody(e.target.value)} placeholder="Text, or an https:// link" aria-label="Artifact content" maxLength={8000} />
                  <Button size="sm" variant="outline" disabled={busy || !artifactName.trim() || !artifactBody.trim()}
                    onClick={() => {
                      const body = artifactBody.trim()
                      void send({ action: 'attach_artifact', artifact: /^https:\/\//i.test(body) ? { kind: 'link', name: artifactName, url: body } : { kind: 'text', name: artifactName, content: body } }, false)
                        .then(() => { setArtifactName(''); setArtifactBody('') })
                    }}>Attach</Button>
                </div>
              </div>
            )}

            {error && <p role="alert" className="text-red-600">{error}</p>}

            <div>
              <p className="text-xs font-medium uppercase text-muted-foreground">History</p>
              {events.length === 0 ? <p className="text-muted-foreground">No history loaded yet.</p> : (
                <ol className="space-y-0.5 text-xs">
                  {events.map(e => <li key={e.id}>{when(e.createdAt)} · {e.actor === 'system' ? 'system' : 'user'} · {e.kind.replace(/_/g, ' ')}{e.toStatus && e.fromStatus !== e.toStatus ? ` (${e.fromStatus ?? 'new'} → ${e.toStatus})` : ''}{e.detail ? ` — ${e.detail}` : ''}</li>)}
                </ol>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function TasksTab({ agents, canEdit }: { agents: AIEmployee[]; canEdit: boolean }) {
  const [tasks, setTasks] = useState<OfficeTask[]>([])
  const [counts, setCounts] = useState<TaskCounts | null>(null)
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ title: '', description: '', acceptanceCriteria: '', assigneeAgentId: '', priority: 'normal', dueAt: '' })
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const response = await api.get<{ tasks: OfficeTask[]; counts: TaskCounts }>(`/api/v1/virtual-office/tasks${filter ? `?status=${encodeURIComponent(filter)}` : ''}`)
      if (!response.success) throw new Error(response.error || 'Tasks could not be loaded.')
      if (!response.data) throw new Error('Tasks could not be loaded.')
      setTasks(response.data.tasks); setCounts(response.data.counts)
    } catch (failure) {
      setError(describeApiFailure(failure, 'Tasks could not be loaded.').message)
    } finally { setLoading(false) }
  }, [filter])
  useEffect(() => { void load() }, [load])

  const activeAgents = useMemo(() => agents.filter(a => a.status === 'ACTIVE'), [agents])

  const create = async () => {
    setSaving(true); setFormError('')
    try {
      const response = await api.post('/api/v1/virtual-office/tasks', {
        title: form.title, description: form.description, acceptanceCriteria: form.acceptanceCriteria, priority: form.priority,
        assigneeAgentId: form.assigneeAgentId || undefined, dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : undefined,
      })
      if (response.success === false) throw new Error(response.error || 'The task was not created.')
      setForm({ title: '', description: '', acceptanceCriteria: '', assigneeAgentId: '', priority: 'normal', dueAt: '' })
      setCreating(false)
      await load()
    } catch (failure) {
      setFormError(describeApiFailure(failure, 'The task was not created.').message)
    } finally { setSaving(false) }
  }

  const chips: Array<[string, number | undefined]> = counts ? [['Active', counts.active], ['Blocked', counts.blocked], ['Awaiting approval', counts.awaiting_approval], ['Overdue', counts.overdue], ['Escalated', counts.escalated], ['Failed', counts.failed], ['Completed', counts.completed]] : []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {chips.map(([label, value]) => <Badge key={label} variant="outline" className={cn((label === 'Overdue' || label === 'Escalated' || label === 'Failed') && (value ?? 0) > 0 && 'border-red-300 text-red-700')}>{label}: {value}</Badge>)}
        </div>
        <div className="flex items-center gap-2">
          <select className={SELECT} aria-label="Filter by status" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">All statuses</option>
            {TASK_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className={cn('mr-1 h-3.5 w-3.5', loading && 'animate-spin')} /> Refresh</Button>
          {canEdit && <Button size="sm" onClick={() => setCreating(c => !c)}><Plus className="mr-1 h-3.5 w-3.5" /> New task</Button>}
        </div>
      </div>

      {creating && canEdit && (
        <Card>
          <CardContent className="space-y-3 p-4">
            <Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Task title" aria-label="Task title" maxLength={200} />
            <Textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="What needs to be done" rows={2} maxLength={4000} aria-label="Description" />
            <Textarea value={form.acceptanceCriteria} onChange={e => setForm({ ...form, acceptanceCriteria: e.target.value })} placeholder="Acceptance criteria: how do we know it is done?" rows={2} maxLength={4000} aria-label="Acceptance criteria" />
            <div className="flex flex-wrap items-center gap-2">
              <select className={SELECT} aria-label="Assign to" value={form.assigneeAgentId} onChange={e => setForm({ ...form, assigneeAgentId: e.target.value })}>
                <option value="">Unassigned</option>
                {activeAgents.map(a => <option key={a.id} value={a.id}>{a.name} — {a.roleTitle}</option>)}
              </select>
              <select className={SELECT} aria-label="Priority" value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}>
                {TASK_PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <Input className="w-56" type="datetime-local" value={form.dueAt} onChange={e => setForm({ ...form, dueAt: e.target.value })} aria-label="Deadline" />
              <Button onClick={() => void create()} disabled={saving || !form.title.trim()}>{saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}Create task</Button>
            </div>
            {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
          </CardContent>
        </Card>
      )}

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {loading && tasks.length === 0 && <p className="text-sm text-muted-foreground">Loading tasks…</p>}
      {!loading && !error && tasks.length === 0 && <p className="text-sm text-muted-foreground">{filter ? 'No tasks with that status.' : canEdit ? 'No tasks yet. Create one and assign it to an AI employee.' : 'No tasks yet.'}</p>}
      <div className="space-y-3">{tasks.map(task => <TaskCard key={task.id} task={task} agents={agents} canEdit={canEdit} onChanged={() => void load()} />)}</div>
    </div>
  )
}
