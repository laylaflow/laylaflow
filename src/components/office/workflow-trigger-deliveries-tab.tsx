'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertTriangle, ChevronLeft, ChevronRight, Loader2, RefreshCw, RotateCcw } from 'lucide-react'

type DeliveryStatus = 'pending' | 'delivering' | 'retrying' | 'delivered' | 'dead'
interface Attempt {
  id: string | number
  attempt_number: number
  status: string
  started_at: string
  finished_at?: string | null
  execution_id?: string | null
  failure?: Record<string, unknown> | null
}
interface Delivery {
  id: string
  workflow_id: string
  project_id: string
  status: DeliveryStatus
  attempt_count: number
  max_attempts: number
  replay_count: number
  execution_id?: string | null
  last_failure?: Record<string, unknown> | null
  created_at: string
  delivered_at?: string | null
  workflow_trigger_events?: { event_type: string; source_event_id: string; created_at: string } | Array<{ event_type: string; source_event_id: string; created_at: string }>
  attempts: Attempt[]
}

const statusTone: Record<DeliveryStatus, string> = {
  pending: 'bg-slate-100 text-slate-700',
  delivering: 'bg-blue-100 text-blue-800',
  retrying: 'bg-amber-100 text-amber-800',
  delivered: 'bg-emerald-100 text-emerald-800',
  dead: 'bg-red-100 text-red-800',
}
const dateText = (value?: string | null) => value ? new Date(value).toLocaleString() : '—'

export function WorkflowTriggerDeliveriesTab({ canReplay }: { canReplay: boolean }) {
  const [status, setStatus] = useState('all')
  const [rows, setRows] = useState<Delivery[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [replaying, setReplaying] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ page: String(page), pageSize: '100', status })
      const response = await api.get<{ deliveries: Delivery[]; total: number }>(`/api/v1/virtual-office/trigger-deliveries?${query}`)
      if (!response.success || !response.data) throw new Error(response.success ? 'Could not load delivery history' : response.error)
      setRows(response.data.deliveries)
      setTotal(response.data.total)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load delivery history')
    } finally {
      setLoading(false)
    }
  }, [page, status])

  useEffect(() => { setPage(1) }, [status])
  useEffect(() => { void refresh() }, [refresh])

  const replay = async (id: string) => {
    setReplaying(id)
    try {
      const response = await api.post(`/api/v1/virtual-office/trigger-deliveries/${encodeURIComponent(id)}/replay`)
      if (!response.success) throw new Error(response.error)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not replay delivery')
    } finally {
      setReplaying(null)
    }
  }

  return (
    <section className="space-y-4" data-testid="workflow-trigger-deliveries">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Workflow trigger deliveries</h2>
          <p className="text-sm text-slate-500">WhatsApp and native error-trigger history, retries, and dead letters.</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="w-40" aria-label="Filter delivery status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="delivering">Delivering</SelectItem>
              <SelectItem value="retrying">Retrying</SelectItem>
              <SelectItem value="delivered">Delivered</SelectItem>
              <SelectItem value="dead">Dead letter</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading} aria-label="Refresh delivery history">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
        </div>
      </div>
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      {loading && rows.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading delivery history…</p>
      ) : rows.length === 0 ? (
        <Card><CardContent className="p-8 text-center text-sm text-slate-500">No workflow trigger deliveries match this filter.</CardContent></Card>
      ) : <div className="space-y-3">
        {rows.map(delivery => {
          const relation = Array.isArray(delivery.workflow_trigger_events) ? delivery.workflow_trigger_events[0] : delivery.workflow_trigger_events
          const failure = delivery.last_failure
          return <Card key={delivery.id} data-delivery-id={delivery.id}>
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className={statusTone[delivery.status]}>{delivery.status}</Badge>
                    <Badge variant="outline">{relation?.event_type ?? 'trigger event'}</Badge>
                    <span className="text-xs text-slate-500">workflow <code>{delivery.workflow_id}</code></span>
                  </div>
                  <p className="mt-1 break-all text-xs text-slate-500">Event {relation?.source_event_id ?? delivery.id} · created {dateText(delivery.created_at)}</p>
                  <p className="mt-1 text-xs text-slate-500">Attempt {delivery.attempt_count}/{delivery.max_attempts} · replays {delivery.replay_count}{delivery.execution_id ? ` · execution ${delivery.execution_id}` : ''}</p>
                </div>
                {delivery.status === 'dead' && canReplay && <Button size="sm" variant="outline" disabled={replaying === delivery.id} onClick={() => void replay(delivery.id)}>
                  {replaying === delivery.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Replay safely
                </Button>}
              </div>
              {failure && <div className="rounded-md border border-red-100 bg-red-50/60 p-3 text-xs text-red-900">
                <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-3.5 w-3.5" /> Latest failure</p>
                <p className="mt-1">{String(failure.message ?? failure.code ?? 'Delivery failed')}</p>
                <details className="mt-2">
                  <summary className="cursor-pointer font-medium">Inspect retry attempts ({delivery.attempts.length})</summary>
                  <ol className="mt-2 space-y-2">
                    {delivery.attempts.map(attempt => <li key={attempt.id} className="rounded border border-red-100 bg-white p-2">
                      <p>Attempt {attempt.attempt_number} · {attempt.status} · started {dateText(attempt.started_at)} · finished {dateText(attempt.finished_at)}</p>
                      {attempt.failure && <pre className="mt-1 overflow-auto whitespace-pre-wrap">{JSON.stringify(attempt.failure, null, 2)}</pre>}
                    </li>)}
                  </ol>
                </details>
              </div>}
            </CardContent>
          </Card>
        })}
      </div>}
      {total > 100 && <nav className="flex items-center justify-between" aria-label="Delivery history pages">
        <span className="text-sm text-slate-500">Page {page} of {Math.ceil(total / 100)} · {total} deliveries</span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setPage(value => Math.max(1, value - 1))} disabled={page <= 1 || loading} aria-label="Previous delivery page"><ChevronLeft className="h-4 w-4" /> Previous</Button>
          <Button size="sm" variant="outline" onClick={() => setPage(value => Math.min(Math.ceil(total / 100), value + 1))} disabled={page >= Math.ceil(total / 100) || loading} aria-label="Next delivery page">Next <ChevronRight className="h-4 w-4" /></Button>
        </div>
      </nav>}
    </section>
  )
}

