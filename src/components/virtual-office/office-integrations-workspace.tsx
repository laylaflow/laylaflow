'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { AreaHeading, EmptyState } from './office-workspace-primitives'
import type { OfficeWorkflowSummary } from './office-flow-model'

type OfficeProject = { id: string; name: string }
type OfficeCredential = { id: string; project_id: string; integration_id: string; name: string; auth_type: string; is_valid: boolean; last_tested_at?: string | null }
type IntegrationManifest = { id: string; name: string; description?: string; authTypes?: string[] }

export function OfficeIntegrationsWorkspace({
  workflows,
  onOpenWorkflow,
}: {
  workflows: OfficeWorkflowSummary[]
  onOpenWorkflow: (workflowId: string) => void
}) {
  const [projects, setProjects] = useState<OfficeProject[]>([])
  const [credentials, setCredentials] = useState<OfficeCredential[]>([])
  const [integrations, setIntegrations] = useState<IntegrationManifest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // `load` only sets state after its awaits, so it is safe to call during
  // the mount effect. `refresh` wraps it with a synchronous spinner flip for
  // the manual Refresh button (user-event context, outside effects).
  const load = useCallback(async () => {
    const [projectResult, credentialResult, integrationResult] = await Promise.allSettled([
      api.get<{ data: OfficeProject[] }>('/api/v1/projects?pageSize=100'),
      api.get<{ data: OfficeCredential[] }>('/api/v1/credentials?pageSize=100'),
      api.get<IntegrationManifest[]>('/api/v1/integrations'),
    ])
    const errors: string[] = []
    if (projectResult.status === 'fulfilled' && projectResult.value.success && projectResult.value.data) setProjects(projectResult.value.data.data || [])
    else errors.push('projects')
    if (credentialResult.status === 'fulfilled' && credentialResult.value.success && credentialResult.value.data) setCredentials(credentialResult.value.data.data || [])
    else errors.push('credentials')
    if (integrationResult.status === 'fulfilled' && integrationResult.value.success && integrationResult.value.data) setIntegrations(integrationResult.value.data)
    else errors.push('integration catalog')
    setError(errors.length ? `Could not load ${errors.join(', ')}.` : null)
    setLoading(false)
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    await load()
  }, [load])

  // One-shot mount fetch. Every setState inside `load` runs after
  // `Promise.allSettled` resolves — there is no synchronous cascading
  // render — but the rule cannot trace across the await boundary.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load() }, [load])

  const httpNodes = useMemo(() => workflows.flatMap(workflow => workflow.definition.nodes
    .filter(node => node.type === 'http_request')
    .map(node => ({
      workflowId: workflow.id, workflowName: workflow.name, workflowStatus: workflow.status,
      nodeId: node.id, label: node.label,
      method: typeof node.config.method === 'string' ? node.config.method.toUpperCase() : 'GET',
      url: typeof node.config.url === 'string' ? node.config.url : 'URL not configured',
      credentialId: typeof node.config.credentialId === 'string' ? node.config.credentialId : null,
      projectId: typeof node.config.projectId === 'string' ? node.config.projectId : null,
    }))), [workflows])

  const credentialById = useMemo(() => new Map(credentials.map(item => [item.id, item])), [credentials])

  return (
    <section data-testid="office-integrations-workspace">
      <AreaHeading eyebrow="Connection layer" title="HTTP & Integrations"
        description="Office HTTP nodes use organization-owned projects and encrypted saved credentials. This inventory shows credential metadata only; secret values never leave the credential vault."
        action={<button type="button" onClick={() => void refresh()} className="rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300">Refresh connections</button>} />
      {error && <p role="status" className="mb-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-[10px] text-amber-200">{error}</p>}
      <div className="mb-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{integrations.length}</p><p className="text-[9px] text-slate-500">Available connectors</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{projects.length}</p><p className="text-[9px] text-slate-500">Projects</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{credentials.filter(item => item.is_valid).length}</p><p className="text-[9px] text-slate-500">Valid saved credentials</p></div>
        <div className="rounded-xl border border-white/10 bg-[#111827] p-3"><p className="text-xl font-semibold text-white">{httpNodes.length}</p><p className="text-[9px] text-slate-500">Office HTTP nodes</p></div>
      </div>
      <div className="grid gap-4 2xl:grid-cols-[1.2fr_.8fr]">
        <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
          <div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-semibold text-white">Office HTTP requests</h3><span className="text-[9px] text-slate-500">Independent node registry</span></div>
          {loading ? <p className="text-[10px] text-slate-500">Loading HTTP configuration…</p> : httpNodes.length === 0 ? <EmptyState title="No HTTP nodes configured" description="Add an HTTP Request node in Office Node Studio to connect an API. Configure method, destination, timeout and a saved credential reference." /> :
            <div className="space-y-2">{httpNodes.map(node => {
              const credential = node.credentialId ? credentialById.get(node.credentialId) : null
              return <article key={node.workflowId + ':' + node.nodeId} className="rounded-lg border border-white/5 bg-black/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] font-semibold text-white">{node.label}</span><span className={node.workflowStatus === 'active' ? 'text-[9px] text-emerald-300' : 'text-[9px] text-slate-500'}>{node.workflowStatus}</span></div>
                <p className="mt-1 break-all font-mono text-[9px] text-cyan-200">{node.method} · {node.url}</p>
                <p className="mt-1 text-[9px] text-slate-500">{credential ? `Credential: ${credential.name} · ${credential.auth_type}` : node.credentialId ? 'Credential reference unavailable' : 'No credential attached'}{node.projectId ? ` · Project ${projects.find(project => project.id === node.projectId)?.name || node.projectId}` : ''}</p>
                <button type="button" onClick={() => onOpenWorkflow(node.workflowId)} className="mt-2 text-[9px] font-semibold text-violet-300">Edit in Office Node Studio →</button>
              </article>
            })}</div>}
        </div>
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <h3 className="mb-3 text-xs font-semibold text-white">Saved connections</h3>
            {loading ? <p className="text-[10px] text-slate-500">Loading credentials…</p> : credentials.length === 0 ? <EmptyState title="No saved credentials" description="Create an integration credential under its organization project, then select that credential in an Office HTTP node." /> :
              <div className="max-h-80 space-y-2 overflow-y-auto">{credentials.map(item => <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-white/5 bg-black/20 p-2">
                <div className="min-w-0"><p className="truncate text-[10px] font-medium text-slate-200">{item.name}</p><p className="text-[9px] text-slate-500">{item.integration_id} · {item.auth_type}</p></div>
                <span className={item.is_valid ? 'shrink-0 text-[9px] text-emerald-300' : 'shrink-0 text-[9px] text-amber-300'}>{item.is_valid ? 'Valid' : 'Needs test'}</span>
              </div>)}</div>}
          </div>
          <div className="rounded-xl border border-white/10 bg-[#111827] p-4">
            <h3 className="mb-2 text-xs font-semibold text-white">Connector catalog</h3>
            <p className="mb-3 text-[9px] text-slate-500">LaylaFlow connectors available to the organization.</p>
            {loading ? <p className="text-[10px] text-slate-500">Loading catalog…</p> : <div className="max-h-72 space-y-1.5 overflow-y-auto">{integrations.slice(0, 60).map(item => <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-black/20 px-2.5 py-2">
              <div className="min-w-0"><p className="truncate text-[10px] text-slate-200">{item.name}</p><p className="text-[8px] text-slate-600">{item.id}</p></div><span className="text-[8px] text-slate-500">{item.authTypes?.join(' · ') || 'Connect'}</span>
            </div>)}</div>}
          </div>
        </div>
      </div>
    </section>
  )
}
