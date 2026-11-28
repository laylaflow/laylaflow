'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Activity, AlertTriangle, Clock3, RefreshCw, ServerCrash, ShieldAlert } from 'lucide-react'
import { api, ApiClientError, type PaginatedData } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

type QueueDiagnosticsSnapshot = {
  generatedAt: string
  statusCounts: Record<string, number>
  pending: {
    total: number
    sampled: boolean
    oldestCreatedAt: string | null
    oldestAgeMs: number | null
    deferred: number
    oldestDeferredAt: string | null
    maxRepublishCount: number
    approachingDeadLetter: number
    republishLimit: number
    approachingThreshold: number
  }
  running: {
    total: number
    sampled: boolean
    withFreshHeartbeat: number
    withStaleHeartbeat: number
    oldestStartedAt: string | null
  }
  deadLetters: {
    total: number
    byReason: Record<string, number>
    latestFinishedAt: string | null
  }
}

type DeadLetter = {
  id: string
  workflow_id: string
  status: string
  dead_letter_reason: string | null
  queue_republish_count: number | null
  queue_deferred_at: string | null
  finished_at: string | null
  error: string | null
  workflows?: { name?: string | null } | null
}

function relativeAge(value: string | null): string {
  if (!value) return 'No recorded timestamp'
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return 'Timestamp unavailable'
  const age = Math.max(0, Date.now() - timestamp)
  if (age < 60_000) return 'Less than a minute ago'
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m ago`
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h ago`
  return `${Math.floor(age / 86_400_000)}d ago`
}

function count(value: number): string {
  return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—'
}

function Metric({ label, value, detail, tone = 'neutral' }: {
  label: string
  value: string
  detail: string
  tone?: 'neutral' | 'warning' | 'danger' | 'success'
}) {
  const toneClass = tone === 'danger' ? 'text-rose-700' : tone === 'warning' ? 'text-amber-700' : tone === 'success' ? 'text-emerald-700' : 'text-slate-900'
  return (
    <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-semibold tabular-nums ${toneClass}`}>{value}</p>
      <p className="mt-1 text-xs text-slate-500">{detail}</p>
    </div>
  )
}

export default function QueueOperationsPanel() {
  const selectedProjectId = useAppStore(state => state.selectedProjectId)
  const [snapshot, setSnapshot] = useState<QueueDiagnosticsSnapshot | null>(null)
  const [deadLetters, setDeadLetters] = useState<DeadLetter[]>([])
  const [deadLetterTotal, setDeadLetterTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [diagnosticsError, setDiagnosticsError] = useState('')
  const [deadLetterError, setDeadLetterError] = useState('')
  const requestSequence = useRef(0)

  const load = useCallback(async (quiet = false) => {
    const requestId = ++requestSequence.current
    if (quiet) setRefreshing(true)
    else setLoading(true)
    setDiagnosticsError('')
    setDeadLetterError('')
    const scope = selectedProjectId ? `?project_id=${encodeURIComponent(selectedProjectId)}` : ''
    const [diagnosticsResult, deadLettersResult] = await Promise.allSettled([
      api.get<QueueDiagnosticsSnapshot>(`/api/v1/executions/queue-diagnostics${scope}`),
      api.get<PaginatedData<DeadLetter>>('/api/v1/executions/dead-letters?page=1&pageSize=5'),
    ])
    if (requestId !== requestSequence.current) return

    if (diagnosticsResult.status === 'fulfilled' && diagnosticsResult.value.success && diagnosticsResult.value.data) {
      setSnapshot(diagnosticsResult.value.data)
    } else {
      const reason = diagnosticsResult.status === 'rejected' ? diagnosticsResult.reason : diagnosticsResult.value
      setDiagnosticsError(reason instanceof ApiClientError || reason instanceof Error ? reason.message : 'Queue diagnostics could not be loaded')
      if (!quiet) setSnapshot(null)
    }

    if (deadLettersResult.status === 'fulfilled' && deadLettersResult.value.success && deadLettersResult.value.data) {
      setDeadLetters(deadLettersResult.value.data.data || [])
      setDeadLetterTotal(deadLettersResult.value.data.pagination?.total || 0)
    } else {
      const reason = deadLettersResult.status === 'rejected' ? deadLettersResult.reason : deadLettersResult.value
      setDeadLetterError(reason instanceof ApiClientError || reason instanceof Error ? reason.message : 'Dead-letter history could not be loaded')
      if (!quiet) {
        setDeadLetters([])
        setDeadLetterTotal(0)
      }
    }
    setLoading(false)
    setRefreshing(false)
  }, [selectedProjectId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount; load() guards against stale responses
    void load()
    return () => { requestSequence.current += 1 }
  }, [load])

  const staleRunning = snapshot?.running.withStaleHeartbeat ?? 0
  const approaching = snapshot?.pending.approachingDeadLetter ?? 0

  return (
    <section aria-labelledby="queue-operations-title" className="mb-7 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="rounded-lg bg-indigo-50 p-2 text-indigo-700"><Activity className="size-5" /></div>
          <div className="min-w-0">
            <h2 id="queue-operations-title" className="text-base font-semibold text-slate-900">Queue & worker health</h2>
            <p className="mt-1 text-sm text-slate-500">Live organization queue pressure, worker heartbeat freshness and terminal dead-letter visibility.</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load(true)} disabled={loading || refreshing} className="shrink-0">
          <RefreshCw className={`mr-2 size-4 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {diagnosticsError && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">Queue health unavailable: {diagnosticsError}</div>}

      {loading && !snapshot ? (
        <Card><CardContent className="py-10 text-center text-sm text-slate-500">Loading queue health…</CardContent></Card>
      ) : snapshot ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Pending backlog" value={count(snapshot.pending.total)} detail={snapshot.pending.oldestAgeMs === null ? 'No pending executions' : `Oldest: ${relativeAge(snapshot.pending.oldestCreatedAt)}`} tone={snapshot.pending.total > 0 ? 'warning' : 'success'} />
            <Metric label="Running workers" value={count(snapshot.running.total)} detail={`${count(snapshot.running.withFreshHeartbeat)} fresh heartbeat(s)`} tone={staleRunning > 0 ? 'danger' : 'success'} />
            <Metric label="Deferred jobs" value={count(snapshot.pending.deferred)} detail="Waiting for organization capacity" tone={snapshot.pending.deferred > 0 ? 'warning' : 'neutral'} />
            <Metric label="Dead letters" value={count(snapshot.deadLetters.total)} detail={`${count(snapshot.deadLetters.byReason.other)} unclassified reason(s)`} tone={snapshot.deadLetters.total > 0 ? 'danger' : 'success'} />
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Operational signals</CardTitle>
              <CardDescription>Exact status totals; detailed backlog and heartbeat signals are bounded to the oldest 500 rows when marked sampled.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-md bg-slate-50 p-3"><p className="text-xs text-slate-500">Stale heartbeats</p><p className="mt-1 text-lg font-semibold tabular-nums">{count(staleRunning)}</p><p className="text-xs text-slate-500">{snapshot.running.sampled ? 'Oldest 500 running rows sampled' : 'All running rows scanned'}</p></div>
              <div className="rounded-md bg-slate-50 p-3"><p className="text-xs text-slate-500">Near dead-letter threshold</p><p className="mt-1 text-lg font-semibold tabular-nums">{count(approaching)}</p><p className="text-xs text-slate-500">At least {count(snapshot.pending.approachingThreshold)} of {count(snapshot.pending.republishLimit)} republish attempts</p></div>
              <div className="rounded-md bg-slate-50 p-3"><p className="text-xs text-slate-500">Maximum republish count</p><p className="mt-1 text-lg font-semibold tabular-nums">{count(snapshot.pending.maxRepublishCount)}</p><p className="text-xs text-slate-500">{snapshot.pending.sampled ? 'Oldest 500 pending rows sampled' : 'All pending rows scanned'}</p></div>
              <div className="rounded-md bg-slate-50 p-3"><p className="text-xs text-slate-500">Last dead-letter</p><p className="mt-1 text-sm font-semibold text-slate-800">{relativeAge(snapshot.deadLetters.latestFinishedAt)}</p><p className="text-xs text-slate-500">Snapshot {relativeAge(snapshot.generatedAt)}</p></div>
            </CardContent>
            {(snapshot.pending.sampled || snapshot.running.sampled) && <p className="px-6 pb-4 text-xs text-amber-700">Some detailed metrics are sampled. Exact totals remain accurate; per-row details cover only the oldest 500 records.</p>}
          </Card>
        </>
      ) : null}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-3">
            <div><CardTitle className="text-sm">Dead-lettered executions</CardTitle><CardDescription>Terminal queue failures. Open an execution to inspect its trace and use the existing replay controls when safe.</CardDescription></div>
            <Badge variant={deadLetterTotal > 0 ? 'destructive' : 'secondary'}>{count(deadLetterTotal)} total</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {deadLetterError && <div role="alert" className="mb-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{deadLetterError}</div>}
          {deadLetters.length === 0 && !deadLetterError ? (
            <div className="flex items-center gap-3 rounded-lg border border-dashed border-slate-200 p-5 text-sm text-slate-500"><ShieldAlert className="size-5 shrink-0" />No dead-lettered executions in this scope.</div>
          ) : (
            <div className="space-y-2">
              {deadLetters.map(item => (
                <button key={item.id} type="button" onClick={() => useAppStore.getState().navigate('execution-detail', { id: item.id })} className="flex w-full flex-col gap-2 rounded-lg border border-slate-200 p-3 text-left transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-slate-800">{item.workflows?.name || 'Workflow execution'}</span>
                    <span className="mt-1 block break-all font-mono text-xs text-slate-500">{item.id}</span>
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center gap-2">
                    <Badge variant="destructive">{item.dead_letter_reason || 'Unknown reason'}</Badge>
                    <span className="text-xs text-slate-500"><Clock3 className="mr-1 inline size-3" />{relativeAge(item.finished_at)}</span>
                    <span className="text-xs text-slate-500">{count(item.queue_republish_count || 0)} attempts</span>
                  </span>
                </button>
              ))}
              {deadLetterTotal > deadLetters.length && <p className="pt-2 text-xs text-slate-500">Showing the 5 most recent of {count(deadLetterTotal)} dead-lettered executions.</p>}
            </div>
          )}
          {deadLetterError && <p className="mt-2 flex items-center gap-2 text-xs text-slate-500"><ServerCrash className="size-3" />Queue diagnostics remain separate; one unavailable endpoint does not hide the other.</p>}
          {approaching > 0 && <p className="mt-3 flex items-center gap-2 text-xs text-amber-700"><AlertTriangle className="size-3" />{count(approaching)} pending execution(s) are approaching the dead-letter threshold.</p>}
        </CardContent>
      </Card>
    </section>
  )
}
