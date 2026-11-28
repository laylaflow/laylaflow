'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Brain, Check, Download, Pencil, RefreshCw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { describeTrace } from '@/lib/agent-run-trace-view'
import { api, ApiClientError } from '@/lib/api-client'
import { delegationDuration, delegationStatusLabel, delegationSummary, bulkApprovable, type DelegationEntryView } from '@/lib/agent-delegation-rows'
import { MEMORY_PENDING_CHANGED_EVENT } from '@/lib/use-pending-memory-suggestions'
import { buildMemoryExport, originLabel, canManageRow, ownPrivateNoteCount, expiryLabel, groupMemories, scopeLabel, sourceLabel, statusLabel, type MemoryRow } from '@/lib/agent-memory-rows'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

interface Settings { memoryEnabled: boolean; delegationEnabled: boolean }
const MAX_CHARS = 2000
const errorText = (error: unknown, fallback: string) => (error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : fallback)
const selectClass = 'h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs'

function ChildTrail({ trace }: { trace: unknown }) {
  const view = describeTrace(trace)
  if (!view) return <p className="w-full text-xs text-muted-foreground">No decision trail was recorded for this sub-agent.</p>
  return (
    <details className="w-full text-xs" data-testid="child-trail">
      <summary className="cursor-pointer text-muted-foreground">Decision trail: {view.stop.label}</summary>
      {view.flags.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-amber-700">{view.flags.map(flag => <li key={flag}>{flag}</li>)}</ul>}
      {view.steps.length > 0 && <ol className="mt-1 list-decimal space-y-0.5 pl-5">{view.steps.map(step => <li key={step.key} className={step.problem ? 'text-rose-600' : 'text-muted-foreground'}>{step.text}</li>)}</ol>}
      {view.dropped > 0 && <p className="mt-1 text-muted-foreground">{view.dropped} more steps were not recorded.</p>}
      <p className="mt-1 text-muted-foreground">Shows what the sub-agent did, not its reasoning. Argument values, results and prompts are never stored.</p>
    </details>
  )
}

export default function AgentMemoryPage() {
  const user = useAppStore(s => s.user)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const [rows, setRows] = useState<MemoryRow[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [delegations, setDelegations] = useState<DelegationEntryView[]>([])
  const [delegationsError, setDelegationsError] = useState(false)
  const projects = useAppStore(s => s.projects)
  const [projectId, setProjectId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [scope, setScope] = useState<'user' | 'org' | 'project'>('user')
  const [kind, setKind] = useState<MemoryRow['kind']>('fact')
  const [content, setContent] = useState('')
  const [retention, setRetention] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const now = useMemo(() => new Date(), [rows])
  const projectNames = useMemo(() => Object.fromEntries(projects.map(p => [p.id, p.name])), [projects])
  const groups = useMemo(() => groupMemories(rows, now), [rows, now])

  const downloadExport = () => {
    try {
      const file = buildMemoryExport(rows, new Date())
      const url = URL.createObjectURL(new Blob([file.json], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url; link.download = file.filename
      document.body.appendChild(link); link.click(); link.remove()
      URL.revokeObjectURL(url)
    } catch { toast.error('Could not create the download') }
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [memory, agent] = await Promise.all([
        api.get<{ memories: MemoryRow[] }>('/api/v1/ai/memory'),
        api.get<{ settings: Settings }>('/api/v1/ai/agent-settings'),
      ])
      if (!memory.success) throw new Error(memory.error)
      if (!agent.success) throw new Error(agent.error)
      setRows(memory.data?.memories ?? []); setSettings(agent.data?.settings ?? null)
      // History is secondary: if it cannot load, memory still works and the page says so.
      try {
        const history = await api.get<{ delegations: DelegationEntryView[] }>('/api/v1/ai/delegation-runs')
        if (!history.success) throw new Error(history.error)
        setDelegations(history.data?.delegations ?? []); setDelegationsError(false)
      } catch { setDelegations([]); setDelegationsError(true) }
    } catch (error) { toast.error(errorText(error, 'Could not load agent memory')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const run = async (key: string, action: () => Promise<void>, success: string) => {
    setBusy(key)
    try { await action(); toast.success(success); await load() }
    catch (error) { toast.error(errorText(error, 'That did not work')) }
    finally { setBusy(null); window.dispatchEvent(new Event(MEMORY_PENDING_CHANGED_EVENT)) }
  }

  const saveSettings = (next: Settings) => run('settings', async () => {
    const response = await api.put('/api/v1/ai/agent-settings', next)
    if (!response.success) throw new Error(response.error)
  }, 'Settings saved')

  const add = () => {
    const days = retention.trim() === '' ? null : Number(retention)
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) { toast.error('Keep for must be a whole number of days from 1 to 3650, or empty'); return }
    if (scope === 'project' && !projectId) { toast.error('Choose a project for this note'); return }
    return run('add', async () => {
      const response = await api.post('/api/v1/ai/memory', { scope: scope === 'project' ? { kind: 'project', projectId } : { kind: scope }, content, kind, ...(days === null ? {} : { retentionDays: days }) })
      if (!response.success) throw new Error(response.error)
      setContent(''); setRetention('')
    }, 'Memory saved')
  }
  const approve = (row: MemoryRow) => run(`approve:${row.id}`, async () => { const r = await api.patch(`/api/v1/ai/memory/${row.id}`, { action: 'approve' }); if (!r.success) throw new Error(r.error) }, 'Approved. Agents can now use it.')
  const bulkApprove = async () => {
    const targets = bulkApprovable(groups.pending, row => canManageRow(row, user))
    if (targets.length === 0) return
    if (!window.confirm(`Approve ${targets.length} suggested note${targets.length === 1 ? '' : 's'}? Agents will be able to use them in future runs. Read them first: approving makes them trusted background facts.`)) return
    setBusy('bulk')
    let approved = 0
    try {
      for (const row of targets) {
        const response = await api.patch(`/api/v1/ai/memory/${row.id}`, { action: 'approve' })
        if (!response.success) throw new Error(response.error)
        approved++
      }
      toast.success(`Approved ${approved} note${approved === 1 ? '' : 's'}`)
    } catch (error) {
      toast.error(`${errorText(error, 'That did not work')}. Approved ${approved} of ${targets.length} before stopping.`)
    } finally { setBusy(null); await load(); window.dispatchEvent(new Event(MEMORY_PENDING_CHANGED_EVENT)) }
  }
  const correct = (id: string, text: string) => run(`correct:${id}`, async () => { const r = await api.patch(`/api/v1/ai/memory/${id}`, { action: 'correct', content: text }); if (!r.success) throw new Error(r.error); setEditing(null) }, 'Corrected. The old text is kept as history until deleted.')
  const privateCount = ownPrivateNoteCount(rows, user?.id)
  const removeAllPrivate = () => {
    if (!window.confirm(`Delete all ${privateCount} of your private note${privateCount === 1 ? '' : 's'}? This includes notes waiting for approval and earlier versions. The text is erased and cannot be recovered. Notes shared with your organization or a project are not affected.`)) return
    return run('delete-all-private', async () => { const r = await api.delete('/api/v1/ai/memory', { confirm: 'delete-my-private-notes' }); if (!r.success) throw new Error(r.error) }, 'Your private notes were deleted')
  }
  const remove = (row: MemoryRow) => {
    if (!window.confirm('Delete this memory? Its text, and the text of every earlier version, is erased and cannot be recovered.')) return
    return run(`delete:${row.id}`, async () => { const r = await api.delete(`/api/v1/ai/memory/${row.id}`); if (!r.success) throw new Error(r.error) }, 'Deleted')
  }

  const rowView = (row: MemoryRow, actions: boolean) => (
    <div key={row.id} className="rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="text-[10px]">{scopeLabel(row.scope, user?.id, projectNames)}</Badge>
        <Badge variant="secondary" className="text-[10px]">{row.kind}</Badge>
        <Badge variant={row.source === 'user' ? 'outline' : 'default'} className="text-[10px]">{sourceLabel(row.source)}</Badge>
        <span className="text-xs text-muted-foreground">{statusLabel(row, now)} · {expiryLabel(row, now)} · {new Date(row.createdAt).toLocaleDateString()}</span>
      </div>
      {originLabel(row) && <p className="mt-1 text-xs text-muted-foreground">{originLabel(row)}. Check it against what you actually asked before approving.</p>}
      {editing?.id === row.id ? (
        <div className="mt-2 space-y-2">
          <Textarea value={editing.text} maxLength={MAX_CHARS} onChange={event => setEditing({ id: row.id, text: event.target.value })} />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy !== null || !editing.text.trim()} onClick={() => void correct(row.id, editing.text)}><Check className="mr-1 h-3 w-3" />Save correction</Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(null)}><X className="mr-1 h-3 w-3" />Cancel</Button>
          </div>
        </div>
      ) : (
        <p className="mt-2 whitespace-pre-wrap break-words">{row.content ?? <span className="italic text-muted-foreground">Text erased</span>}</p>
      )}
      {actions && editing?.id !== row.id && canManageRow(row, user) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {row.status === 'pending' && <Button size="sm" disabled={busy !== null} onClick={() => void approve(row)}><Check className="mr-1 h-3 w-3" />Approve</Button>}
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setEditing({ id: row.id, text: row.content ?? '' })}><Pencil className="mr-1 h-3 w-3" />Correct</Button>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void remove(row)}><Trash2 className="mr-1 h-3 w-3" />Delete</Button>
        </div>
      )}
    </div>
  )

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2"><Brain className="h-5 w-5" /><h1 className="text-xl font-semibold">Agent Memory</h1></div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}><RefreshCw className={`mr-1 h-3 w-3 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Organization switches</CardTitle>
          <CardDescription>Both are off until an owner or admin turns them on. Agent runs must also ask for them.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {([['memoryEnabled', 'Agent memory', 'Agents may be shown notes saved here (only ones the person running them may read).'], ['delegationEnabled', 'Agent delegation', 'Virtual Office managers may assign bounded tasks to their active direct-report specialists. External read tools are optional and remain permission-controlled.']] as const).map(([key, label, help]) => (
            <div key={key} className="flex items-start justify-between gap-4">
              <div><Label className="font-medium">{label}</Label><p className="text-xs text-muted-foreground">{help}</p></div>
              <Switch checked={settings?.[key] === true} disabled={!isAdmin || !settings || busy !== null} aria-label={label} onCheckedChange={checked => settings && void saveSettings({ ...settings, [key]: checked })} />
            </div>
          ))}
          {!isAdmin && <p className="text-xs text-muted-foreground">Only owners and admins can change these.</p>}
        </CardContent>
      </Card>

      <Alert>
        <AlertTitle>How agents use memory</AlertTitle>
        <AlertDescription>Notes are shown to the model as background facts only. They cannot give an agent new tools or permissions. Notes an agent suggests wait here until a person approves them. Do not store passwords or API keys: anything that looks like one is rejected.</AlertDescription>
      </Alert>

      <Card>
        <CardHeader><CardTitle className="text-base">Add a note</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div><Label htmlFor="memory-scope">Who can use it</Label>
              <select id="memory-scope" className={selectClass} value={scope} onChange={event => setScope(event.target.value as 'user' | 'org' | 'project')}>
                <option value="user">Only me</option>
                {isAdmin && <option value="org">Everyone in the organization</option>}
                {projects.length > 0 && <option value="project">Everyone on a project</option>}
              </select></div>
            {scope === 'project' && (
              <div><Label htmlFor="memory-project">Project</Label>
                <select id="memory-project" className={selectClass} value={projectId} onChange={event => setProjectId(event.target.value)}>
                  <option value="">Choose…</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select></div>
            )}
            <div><Label htmlFor="memory-kind">Type</Label>
              <select id="memory-kind" className={selectClass} value={kind} onChange={event => setKind(event.target.value as MemoryRow['kind'])}>
                <option value="fact">Fact</option><option value="preference">Preference</option><option value="procedure">Procedure</option>
              </select></div>
            <div><Label htmlFor="memory-retention">Keep for (days, optional)</Label>
              <Input id="memory-retention" inputMode="numeric" placeholder="Until deleted" value={retention} onChange={event => setRetention(event.target.value)} /></div>
          </div>
          <div><Label htmlFor="memory-content">Note</Label>
            <Textarea id="memory-content" value={content} maxLength={MAX_CHARS} onChange={event => setContent(event.target.value)} placeholder="For example: Weekly reports go to the finance channel on Fridays." />
            <p className="mt-1 text-right text-xs text-muted-foreground">{content.length}/{MAX_CHARS}</p></div>
          <Button disabled={busy !== null || !content.trim()} onClick={() => void add()}>Save note</Button>
        </CardContent>
      </Card>

      {groups.pending.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Waiting for approval ({groups.pending.length})</h2>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">Suggested by agents or imports. Not used by any run until you approve it.</p>
            {bulkApprovable(groups.pending, row => canManageRow(row, user)).length > 1 && (
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void bulkApprove()}><Check className="mr-1 h-3 w-3" />Approve all ({bulkApprovable(groups.pending, row => canManageRow(row, user)).length})</Button>
            )}
          </div>
          {groups.pending.map(row => rowView(row, true))}
        </section>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Active notes ({groups.active.length})</h2>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" data-testid="memory-export" disabled={loading || rows.length === 0} onClick={downloadExport}><Download className="mr-1 h-3 w-3" />Download my notes</Button>
            {privateCount > 0 && <Button size="sm" variant="outline" data-testid="memory-delete-all-private" disabled={busy !== null} onClick={() => void removeAllPrivate()}><Trash2 className="mr-1 h-3 w-3" />Delete all my private notes ({privateCount})</Button>}
          </div>
        </div>
        {loading && rows.length === 0 ? <p className="text-sm text-muted-foreground">Loading…</p> : groups.active.length === 0 ? <p className="text-sm text-muted-foreground">No active notes yet.</p> : groups.active.map(row => rowView(row, true))}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Delegation history</h2>
        <p className="text-xs text-muted-foreground">{isAdmin ? 'Every delegated run in your organization.' : 'Delegated runs under agent runs you started.'} Only metadata is kept: which tools were lent, the outcome and token use. Never prompts or results.</p>
        {delegationsError ? <p className="text-sm text-destructive">Delegation history could not be loaded.</p> : (
          <>
            <p className="text-xs text-muted-foreground">{delegationSummary(delegations)}</p>
            {delegations.slice(0, 25).map(entry => (
              <div key={entry.childRunId} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
                <Badge variant={entry.status === 'completed' ? 'secondary' : entry.status === 'running' ? 'outline' : 'destructive'} className="text-[10px]">{delegationStatusLabel(entry.status)}</Badge>
                <Badge variant="outline" className="text-[10px]">{entry.depth === 1 ? 'Sub-agent' : 'Sub-sub-agent'}</Badge>
                <span className="text-xs text-muted-foreground">{new Date(entry.startedAt).toLocaleString()} · {delegationDuration(entry)} · {entry.totalTokens === null ? 'tokens unknown' : `${entry.totalTokens.toLocaleString()} tokens`} · {entry.toolCalls === null ? 'tool calls unknown' : `${entry.toolCalls} tool call${entry.toolCalls === 1 ? '' : 's'}`}</span>
                <span className="w-full text-xs text-muted-foreground">Tools lent: {entry.toolNames.length ? entry.toolNames.join(', ') : 'none'}{entry.errorCode ? ` · Error: ${entry.errorCode}` : ''}{entry.startedByMe ? ' · started by you' : ''}</span>
                {entry.status !== 'running' && entry.status !== 'refused' && <ChildTrail trace={entry.trace} />}
              </div>
            ))}
          </>
        )}
      </section>

      {groups.history.length > 0 && (
        <section className="space-y-2">
          <Button variant="ghost" size="sm" onClick={() => setShowHistory(value => !value)}>{showHistory ? 'Hide' : 'Show'} history ({groups.history.length})</Button>
          {showHistory && groups.history.map(row => rowView(row, false))}
        </section>
      )}
    </div>
  )
}
