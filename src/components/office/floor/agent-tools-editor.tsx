'use client'

// The connected apps an employee may use during a pipeline run, and whether each may ask to make a change.

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Button } from '@/components/ui/button'
import { TOOL_APP_CAPABILITIES, type ToolGrant } from '@/services/virtual-office/agent-tool-rules'

interface ToolsView { grants: ToolGrant[]; maxGrants: number; unavailableReason: string | null }
interface AppConnection { id: string; name: string; integration_id: string; is_valid?: boolean }

const sameGrants = (a: ToolGrant[], b: ToolGrant[]) =>
  a.length === b.length && a.every(grant => b.some(other => other.credentialId === grant.credentialId && other.allowProposals === grant.allowProposals))

export function AgentToolsEditor({ agentId, model }: { agentId: string; model: string }) {
  const [view, setView] = useState<ToolsView | null>(null)
  const [grants, setGrants] = useState<ToolGrant[]>([])
  const [apps, setApps] = useState<AppConnection[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  function load(next: ToolsView) { setView(next); setGrants(next.grants) }

  useEffect(() => {
    let live = true
    setView(null); setError(''); setMessage('')
    api.get<ToolsView>(`/api/v1/virtual-office/agents/${agentId}/tools`)
      .then(response => { if (live && response.success !== false && response.data) load(response.data) })
      .catch(failure => { if (live) setError(describeApiFailure(failure, 'The app access list could not be loaded.').message) })
    return () => { live = false }
  }, [agentId, model])

  useEffect(() => {
    let live = true
    api.get<unknown>('/api/v1/credentials?limit=100').then(result => {
      if (!live || !result.success) return
      const raw = result.data as { data?: unknown[] } | unknown[] | undefined
      const rows = (Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []) as AppConnection[]
      setApps(rows.filter(row => row.is_valid !== false && TOOL_APP_CAPABILITIES[row.integration_id]))
    }).catch(() => { if (live) setApps([]) })
    return () => { live = false }
  }, [])

  function toggle(credentialId: string, on: boolean) {
    setMessage('')
    setGrants(current => on ? [...current, { credentialId, allowProposals: false }] : current.filter(grant => grant.credentialId !== credentialId))
  }
  function setProposals(credentialId: string, allowProposals: boolean) {
    setGrants(current => current.map(grant => grant.credentialId === credentialId ? { ...grant, allowProposals } : grant))
  }

  async function save() {
    setSaving(true); setError(''); setMessage('')
    try {
      const response = await api.put<ToolsView>(`/api/v1/virtual-office/agents/${agentId}/tools`, { grants })
      if (response.success !== false && response.data) { load(response.data); setMessage('Saved.') }
    } catch (failure) {
      setError(describeApiFailure(failure, 'The app access list could not be saved.').message)
    } finally { setSaving(false) }
  }

  const dirty = view !== null && !sameGrants(grants, view.grants)
  const max = view?.maxGrants ?? 10

  return (
    <div data-testid="agent-tools-editor">
      <p className="text-[10px] font-semibold tracking-wider text-slate-500">CONNECTED APPS THIS EMPLOYEE MAY USE</p>
      <div className="mt-1 grid gap-2">
        {view?.unavailableReason && <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800" data-testid="agent-tools-unavailable">{view.unavailableReason}</p>}
        {apps !== null && apps.length === 0 && <p className="text-xs text-slate-500">No usable apps are connected yet. Connect Airtable, Stripe, Google Sheets, Gmail, Notion or GitHub first.</p>}
        {(apps ?? []).map(app => {
          const capability = TOOL_APP_CAPABILITIES[app.integration_id]
          const grant = grants.find(candidate => candidate.credentialId === app.id)
          return (
            <div key={app.id} className="rounded-md border border-slate-200 p-2" data-testid="agent-tool-app">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={Boolean(grant)} disabled={saving || view === null || (!grant && grants.length >= max)} onChange={event => toggle(app.id, event.target.checked)} />
                <span>
                  <span className="font-medium">{app.name || capability.label}</span>
                  <span className="block text-xs text-slate-500">{capability.label}: {capability.reads ? `can ${capability.reads}` : 'cannot read anything, only ask to send'}</span>
                </span>
              </label>
              {grant && capability.writes && (
                <label className="ml-6 mt-1 flex items-start gap-2 text-xs text-slate-600">
                  <input type="checkbox" className="mt-0.5" checked={grant.allowProposals} disabled={saving} onChange={event => setProposals(app.id, event.target.checked)} />
                  <span>May ask to {capability.writes}. A person must approve it and run it. Nothing happens on its own.</span>
                </label>
              )}
            </div>
          )
        })}
        <p className="text-xs text-slate-500">It uses these apps as you, so keep to what it needs. Apps must come from one project. Used in pipeline runs only, not in chat.</p>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" className="h-8" disabled={saving || !dirty} onClick={() => void save()} data-testid="agent-tools-save">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save app access'}
          </Button>
          {message && <span className="text-xs text-emerald-700">{message}</span>}
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>
    </div>
  )
}
