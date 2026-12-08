'use client'

import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { AppActionConfig } from '@/lib/office-types'

type CatalogField = { name: string; label: string; type?: string; required?: boolean }
type CatalogApp = { key: string; name: string; operations: Array<{ key: string; name: string; inputs: CatalogField[] }> }
type SavedConnection = { id: string; name: string; integration_id: string; is_valid?: boolean }

export const EMPTY_APP: AppActionConfig = { integration: '', operation: '', credentialId: '', input: {} }

/**
 * Pick the app, the action and the saved connection a step really runs, then fill in its inputs.
 * Inputs may use {{subject}}, {{draftSummary}}, {{trigger.field}} and {{steps.NODE_ID.field}}.
 */
export function AppStepFields({ value, onChange }: { value: AppActionConfig; onChange: (next: AppActionConfig) => void }) {
  const [catalog, setCatalog] = useState<CatalogApp[]>([])
  const [connections, setConnections] = useState<SavedConnection[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let live = true
    void Promise.all([
      api.get<CatalogApp[]>('/api/v1/integrations'),
      api.get<unknown>('/api/v1/credentials?limit=100'),
    ]).then(([apps, creds]) => {
      if (!live) return
      if (apps.success && Array.isArray(apps.data)) setCatalog(apps.data)
      if (creds.success) {
        const raw = creds.data as { data?: SavedConnection[] } | SavedConnection[] | undefined
        const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
        setConnections(rows)
      }
      setLoaded(true)
    }).catch(() => { if (live) setLoaded(true) })
    return () => { live = false }
  }, [])

  const app = useMemo(() => catalog.find(item => item.key === value.integration), [catalog, value.integration])
  const operation = useMemo(() => app?.operations.find(item => item.key === value.operation), [app, value.operation])
  const matchingConnections = connections.filter(connection => connection.integration_id === value.integration)
  const usable = matchingConnections.filter(connection => connection.is_valid !== false)

  return (
    <div className="grid gap-2 rounded-md border border-slate-200 p-2.5" data-testid="office-app-step-fields">
      <p className="text-xs font-semibold text-slate-700">App this step runs</p>
      <div className="grid gap-1 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label className="text-xs">App</Label>
          <Select value={value.integration || undefined} onValueChange={key => onChange({ ...EMPTY_APP, integration: key })}>
            <SelectTrigger aria-label="App"><SelectValue placeholder={loaded ? 'Choose an app' : 'Loading apps…'} /></SelectTrigger>
            <SelectContent>{catalog.map(item => <SelectItem key={item.key} value={item.key}>{item.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="grid gap-1">
          <Label className="text-xs">Action</Label>
          <Select value={value.operation || undefined} disabled={!app} onValueChange={key => onChange({ ...value, operation: key, input: {} })}>
            <SelectTrigger aria-label="Action"><SelectValue placeholder="Choose an action" /></SelectTrigger>
            <SelectContent>{(app?.operations || []).map(item => <SelectItem key={item.key} value={item.key}>{item.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      {app && (
        <div className="grid gap-1">
          <Label className="text-xs">Saved connection</Label>
          <Select value={value.credentialId || undefined} onValueChange={id => onChange({ ...value, credentialId: id })}>
            <SelectTrigger aria-label="Saved connection"><SelectValue placeholder={usable.length ? 'Choose a connection' : `No ${app.name} connection saved yet`} /></SelectTrigger>
            <SelectContent>{matchingConnections.map(connection => <SelectItem key={connection.id} value={connection.id}>{connection.name}{connection.is_valid === false ? ' (needs reconnecting)' : ''}</SelectItem>)}</SelectContent>
          </Select>
          {usable.length === 0 && loaded && <p className="text-[11px] text-amber-600">Connect or reconnect {app.name} under Integrations before running this step. It is configured but will stop safely without a valid saved connection; nothing will be sent.</p>}
        </div>
      )}
      {operation && operation.inputs.length > 0 && (
        <div className="grid gap-1.5">
          {operation.inputs.map(field => (
            <div key={field.name} className="grid gap-0.5">
              <Label className="text-xs">{field.label || field.name}{field.required ? ' *' : ''}</Label>
              <Input value={value.input[field.name] ?? ''} onChange={event => onChange({ ...value, input: { ...value.input, [field.name]: event.target.value } })} className="h-8 text-xs" placeholder="{{subject}} or {{trigger.lead.email}}" />
            </div>
          ))}
          <p className="text-[11px] text-slate-400">Use {'{{subject}}'}, {'{{draftSummary}}'}, {'{{trigger.field}}'} or {'{{steps.NODE_ID.field}}'} to fill a value from the run.</p>
        </div>
      )}
    </div>
  )
}
