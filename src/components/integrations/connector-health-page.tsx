'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, CircleDashed, RefreshCw, ShieldCheck } from 'lucide-react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { ConnectorHealthEntry, ConnectorVerificationStatus } from '@/services/connector-health'

interface HealthResponse { connectors: ConnectorHealthEntry[]; contractCheckedAt: string }

const STATUS_LABEL: Record<ConnectorVerificationStatus, string> = {
  live_verified: 'Live verified',
  contract_verified: 'Contract checks only',
  unverified: 'Unverified',
  failing: 'Failing',
}
const STATUS_STYLE: Record<ConnectorVerificationStatus, string> = {
  live_verified: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  contract_verified: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  unverified: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  failing: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
}

function StatusIcon({ status }: { status: ConnectorVerificationStatus }) {
  if (status === 'live_verified') return <ShieldCheck className="size-4" />
  if (status === 'contract_verified') return <CheckCircle2 className="size-4" />
  if (status === 'failing') return <AlertTriangle className="size-4" />
  return <CircleDashed className="size-4" />
}

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleString() : 'never')

export default function ConnectorHealthPage() {
  const navigate = useAppStore(s => s.navigate)
  const [data, setData] = useState<HealthResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [testing, setTesting] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.get<HealthResponse>('/api/v1/integrations/health')
      if (!response.success) throw new Error(response.error)
      if (!response.data) throw new Error('Could not load connector health')
      setData(response.data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load connector health')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const reverify = async (credentialId: string) => {
    setTesting(credentialId)
    try {
      const response = await api.post<{ valid: boolean }>(`/api/v1/credentials/${encodeURIComponent(credentialId)}/test`)
      if (!response.success) throw new Error(response.error || 'The test could not run')
      if (response.data?.valid) toast.success('The provider accepted this credential')
      else toast.error('The provider rejected this credential. Reconnect it.')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'The test could not run')
    } finally {
      setTesting(null)
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Connector health</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            “Live verified” means someone ran the connector against the real provider and recorded the evidence. “Contract checks only” means it passes our
            mocked-provider checks (error handling, retry, credential safety) and has not been proven against the real service.
          </p>
          {data && <p className="mt-1 text-xs text-muted-foreground">Contract checks last generated {formatDate(data.contractCheckedAt)}</p>}
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`mr-2 size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      {error && <Card><CardContent className="p-4 text-sm text-red-600" role="alert">{error}</CardContent></Card>}
      {loading && !data && <p className="text-sm text-muted-foreground">Loading connector health…</p>}
      {data && data.connectors.length === 0 && <p className="text-sm text-muted-foreground">No connectors to report yet.</p>}

      <div className="space-y-4">
        {data?.connectors.map(entry => (
          <Card key={entry.integration}>
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <h2 className="text-lg font-medium capitalize">{entry.integration.replace(/_/g, ' ')}</h2>
                  <Badge className={`gap-1 ${STATUS_STYLE[entry.status]}`}><StatusIcon status={entry.status} />{STATUS_LABEL[entry.status]}</Badge>
                </div>
                <Button variant="ghost" size="sm" onClick={() => navigate('credentials', { connect: entry.integration })}>
                  {entry.credentials.length === 0 ? 'Connect account' : 'Manage credentials'}
                </Button>
              </div>

              <p className="text-sm">{entry.remediation}</p>

              <dl className="grid gap-x-6 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
                <div><dt className="inline font-medium">Operations checked: </dt><dd className="inline">{entry.contractOperations.join(', ') || 'none'}</dd></div>
                <div><dt className="inline font-medium">Live verified: </dt><dd className="inline">{entry.liveVerifiedOn ? `${entry.liveVerifiedOn} (${entry.liveVerifiedOperations.join(', ')})` : 'not yet'}</dd></div>
                <div><dt className="inline font-medium">Recent failures in this server: </dt><dd className="inline">{entry.recentFailures}</dd></div>
                {entry.liveEvidence && <div><dt className="inline font-medium">Evidence: </dt><dd className="inline">{entry.liveEvidence}</dd></div>}
              </dl>

              {entry.failedChecks.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-sm text-red-600">
                  {entry.failedChecks.map(c => <li key={c.id}>{c.id}: {c.detail}</li>)}
                </ul>
              )}

              {entry.credentials.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {entry.credentials.map(c => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                      <div>
                        <span className="font-medium">{c.name}</span>
                        <span className="ml-2 text-xs text-muted-foreground">last tested {formatDate(c.lastTestedAt)}</span>
                        {c.problem && <p className="text-xs text-red-600">{c.problem}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={c.authStatus === 'valid' ? 'secondary' : c.authStatus === 'untested' ? 'outline' : 'destructive'}>{c.authStatus}</Badge>
                        <Button size="sm" variant="outline" disabled={testing === c.id} onClick={() => void reverify(c.id)}>
                          {testing === c.id ? 'Testing…' : 'Test again'}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}
