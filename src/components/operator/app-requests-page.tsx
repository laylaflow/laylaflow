'use client'

// Platform operator view: which apps customers asked for, grouped by demand.
// Reachable only for people named in PLATFORM_OPERATOR_EMAILS; the server answers 404 to everyone else.

import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { api } from '@/lib/api-client'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import type { AppRequestGroup, AppRequestStatus } from '@/services/app-request-insights'

type Range = '30d' | 'all'
interface Listing { range: Range; groups: AppRequestGroup[]; totalRequests: number; truncated: boolean }

const STATUS_STYLE: Record<AppRequestStatus, string> = {
  open: 'border-amber-200 bg-amber-50 text-amber-800',
  built: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  declined: 'border-slate-200 bg-slate-100 text-slate-600',
}

export default function AppRequestsPage() {
  const [range, setRange] = useState<Range>('30d')
  const [data, setData] = useState<Listing | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState('')
  const [hideClosed, setHideClosed] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const response = await api.get<Listing>(`/api/v1/operator/app-requests?range=${range}`)
    setLoading(false)
    if (response.success === false || !response.data) {
      setError(response.success === false ? response.error : 'No data came back.')
      return
    }
    setData(response.data)
  }, [range])

  useEffect(() => { void load() }, [load])

  async function mark(group: AppRequestGroup, status: AppRequestStatus) {
    setBusyKey(group.key)
    const response = await api.patch(`/api/v1/operator/app-requests`, { name: group.name, status })
    setBusyKey('')
    if (response.success === false) { toast.error(response.error || 'Could not update the request'); return }
    toast.success(`${group.name} marked ${status}`)
    await load()
  }

  const groups = (data?.groups ?? []).filter(group => !hideClosed || group.status === 'open')

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">App requests</h1>
          <p className="text-sm text-slate-500">What customers searched for and did not find, most asked first.</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5" role="group" aria-label="Time range">
            {(['30d', 'all'] as const).map(value => (
              <button key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)} data-testid={`range-${value}`}
                className={`rounded px-2.5 py-1 text-xs font-medium ${range === value ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                {value === '30d' ? 'Last 30 days' : 'All time'}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={hideClosed} onChange={event => setHideClosed(event.target.checked)} />
            Open only
          </label>
        </div>
      </div>

      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-700">{error}</p>}
      {loading && !data && <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading requests</div>}
      {data?.truncated && <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">Showing the newest 5000 requests only. Counts for older ones may be low.</p>}
      {data && groups.length === 0 && !loading && (
        <p className="rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600" data-testid="app-requests-empty">
          {data.groups.length === 0 ? 'No requests in this period yet.' : 'Nothing open. Untick "Open only" to see closed ones.'}
        </p>
      )}

      <ul className="space-y-2">
        {groups.map(group => (
          <li key={group.key}>
            <Card>
              <CardContent className="space-y-2 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900" data-testid="app-request-name">{group.name}</span>
                  <Badge variant="outline" className={STATUS_STYLE[group.status]}>{group.status}</Badge>
                  <span className="text-xs text-slate-500">{group.requests} {group.requests === 1 ? 'request' : 'requests'} from {group.organizations} {group.organizations === 1 ? 'organization' : 'organizations'}</span>
                  <span className="ml-auto text-xs text-slate-400">Latest {new Date(group.latestAt).toLocaleDateString()}</span>
                </div>
                {group.notes.length > 0 && (
                  <ul className="space-y-1 text-xs text-slate-600">
                    {group.notes.map(note => <li key={note} className="rounded bg-slate-50 px-2 py-1">{note}</li>)}
                  </ul>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {group.status !== 'built' && <Button size="sm" variant="outline" disabled={busyKey === group.key} onClick={() => void mark(group, 'built')}>Mark as built</Button>}
                  {group.status !== 'declined' && <Button size="sm" variant="outline" disabled={busyKey === group.key} onClick={() => void mark(group, 'declined')}>Decline</Button>}
                  {group.status !== 'open' && <Button size="sm" variant="ghost" disabled={busyKey === group.key} onClick={() => void mark(group, 'open')}>Reopen</Button>}
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  )
}
