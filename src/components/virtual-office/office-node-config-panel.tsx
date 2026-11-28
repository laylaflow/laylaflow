'use client'

// Per-node-type configuration editors for the Office Node Studio.
// Receives the selected flow node plus catalog data and reports edits
// back through the same callbacks the studio owns.

import { toast } from 'sonner'
import { GitBranch } from 'lucide-react'
import type { Dispatch, SetStateAction } from 'react'
import type {
  CatalogApp, CatalogField, FlowNode, OfficeAgentRole, OfficeCredential, OfficeMember, OfficeProject,
} from './office-flow-model'

export function OfficeNodeConfigPanel({
  selectedNode,
  canManage,
  setNodes,
  configText,
  setConfigText,
  configError,
  updateSelectedConfig,
  applyConfig,
  onRemoveNode,
  officeCredentials,
  officeCredentialsError,
  agentRoles,
  agentRolesError,
  officeProjects,
  officeProjectsError,
  officeMembers,
  officeMembersError,
  appCatalog,
  appCatalogError,
}: {
  selectedNode: FlowNode | null
  canManage: boolean
  setNodes: Dispatch<SetStateAction<FlowNode[]>>
  configText: string
  setConfigText: Dispatch<SetStateAction<string>>
  configError: string | null
  updateSelectedConfig: (patch: Record<string, unknown>) => void
  applyConfig: () => void
  onRemoveNode: () => void
  officeCredentials: OfficeCredential[]
  officeCredentialsError: string | null
  agentRoles: OfficeAgentRole[]
  agentRolesError: string | null
  officeProjects: OfficeProject[]
  officeProjectsError: string | null
  officeMembers: OfficeMember[]
  officeMembersError: string | null
  appCatalog: CatalogApp[]
  appCatalogError: string | null
}) {
  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-violet-200"><GitBranch className="h-3.5 w-3.5"/>Node configuration</div>
      {selectedNode ? (
        <div className="space-y-2 rounded-xl border border-white/10 bg-slate-950/70 p-3">
          <label className="block text-[9px] text-slate-400">Node label</label>
          <input value={selectedNode.data.label} readOnly={!canManage} onChange={event => setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, label: event.target.value } } : node))} maxLength={120} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/>
          <p className="text-[9px] text-slate-500">{selectedNode.data.officeType.replaceAll('_',' ')} · {selectedNode.id}</p>
          {selectedNode.data.officeType === 'http_request' && <div className="space-y-1">
            <label htmlFor="office-http-credential" className="block pt-1 text-[9px] text-slate-400">Saved API credential</label>
            <select id="office-http-credential" disabled={!canManage} value={typeof selectedNode.data.config.credentialId === 'string' ? selectedNode.data.config.credentialId : ''} onChange={event => {
              const credential = officeCredentials.find(item => item.id === event.target.value)
              const nextConfig = {
                ...selectedNode.data.config,
                credentialId: credential?.id || '',
                projectId: credential?.project_id || '',
              }
              setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
              setConfigText(JSON.stringify(nextConfig, null, 2))
            }} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
              <option value="">No saved credential (public endpoint)</option>
              {officeCredentials.map(credential => <option key={credential.id} value={credential.id}>{credential.name} · {credential.integration_id} · {credential.auth_type}</option>)}
            </select>
            {officeCredentialsError && <p role="status" className="text-[9px] text-rose-300">{officeCredentialsError}</p>}
            <p className="text-[9px] text-slate-500">Credential secrets are resolved by the worker from the encrypted vault and are never stored in this workflow.</p>
          </div>}
          {['ai_agent', 'ai_assistant', 'classifier'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-violet-300/10 bg-violet-300/[.03] p-2">
            <label htmlFor="office-agent-role" className="block pt-1 text-[9px] text-slate-400">Office Agent role</label>
            <select id="office-agent-role" disabled={!canManage} value={typeof selectedNode.data.config.roleId === 'string' ? selectedNode.data.config.roleId : ''} onChange={event => {
              const nextConfig = { ...selectedNode.data.config, roleId: event.target.value }
              setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
              setConfigText(JSON.stringify(nextConfig, null, 2))
            }} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
              <option value="">Choose an active Office Agent</option>
              {agentRoles.map(role => <option key={role.id} value={role.id}>{role.name} · {role.roleType.replaceAll('_',' ')}</option>)}
            </select>
            {agentRolesError && <p role="status" className="text-[9px] text-rose-300">{agentRolesError}</p>}
            <label htmlFor="office-agent-project" className="block pt-2 text-[9px] text-slate-400">Project and connected tools</label>
            <select id="office-agent-project" disabled={!canManage} value={typeof selectedNode.data.config.projectId === 'string' ? selectedNode.data.config.projectId : ''} onChange={event => {
              const nextConfig = { ...selectedNode.data.config, projectId: event.target.value, credentialIds: [] }
              setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
              setConfigText(JSON.stringify(nextConfig, null, 2))
            }} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
              <option value="">AI-only (no integration tools)</option>
              {officeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            {officeProjectsError && <p role="status" className="text-[9px] text-rose-300">{officeProjectsError}</p>}
            {typeof selectedNode.data.config.projectId === 'string' && selectedNode.data.config.projectId && <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-white/5 bg-slate-950/60 p-2">
              <p className="mb-1 text-[9px] text-slate-400">Select 1–10 credentials for this AI Employee</p>
              {officeCredentials.filter(credential => credential.project_id === selectedNode.data.config.projectId).map(credential => {
                const selectedIds = Array.isArray(selectedNode.data.config.credentialIds) ? selectedNode.data.config.credentialIds.filter((id): id is string => typeof id === 'string') : []
                return <label key={credential.id} className="flex items-center gap-2 py-1 text-[9px] text-slate-300">
                  <input type="checkbox" disabled={!canManage} checked={selectedIds.includes(credential.id)} onChange={event => {
                    const nextIds = event.target.checked ? [...selectedIds, credential.id] : selectedIds.filter(id => id !== credential.id)
                    if (nextIds.length > 10) { toast.error('An AI Employee can use at most 10 saved credentials'); return }
                    const nextConfig = { ...selectedNode.data.config, credentialIds: nextIds }
                    setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                    setConfigText(JSON.stringify(nextConfig, null, 2))
                  }}/>
                  <span className="min-w-0 flex-1 truncate">{credential.name}</span>
                  <span className="shrink-0 text-slate-500">{credential.integration_id}</span>
                </label>
              })}
              {officeCredentials.filter(credential => credential.project_id === selectedNode.data.config.projectId).length === 0 && <p className="text-[9px] text-slate-500">No valid credentials are connected to this project.</p>}
            </div>}
            {officeCredentialsError && <p role="status" className="text-[9px] text-rose-300">{officeCredentialsError}</p>}
            <p className="text-[9px] text-slate-500">Tools are role-scoped: autonomous read operations only; writes are submitted as proposals for approval, never executed directly.</p>
          </div>}
          {selectedNode.data.officeType === 'app_action' && (() => {
            const config = selectedNode.data.config
            const app = appCatalog.find(item => item.key === config.integration)
            const operation = app?.operations.find(item => item.key === config.operation)
            const input = (config.input && typeof config.input === 'object' && !Array.isArray(config.input) ? config.input : {}) as Record<string, unknown>
            const credentials = officeCredentials.filter(credential => credential.project_id === config.projectId && credential.integration_id === config.integration)
            const setInput = (field: CatalogField, raw: string) => {
              const next: Record<string, unknown> = { ...input }
              if (raw === '') delete next[field.name]
              else if (field.type === 'number' && /^-?\d+(\.\d+)?$/.test(raw)) next[field.name] = Number(raw)
              else if (field.type === 'boolean' && (raw === 'true' || raw === 'false')) next[field.name] = raw === 'true'
              else next[field.name] = raw
              updateSelectedConfig({ input: next })
            }
            return <div className="space-y-2 rounded-lg border border-teal-300/10 bg-teal-300/[.03] p-2" data-testid="office-app-action-config">
              <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-teal-200">App action</p>
              <label className="block text-[9px] text-slate-400">App<select value={String(config.integration || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ integration: event.target.value, operation: '', credentialId: '', input: {} })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose an app</option>{appCatalog.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>
              {appCatalogError && <p role="status" className="text-[9px] text-rose-300">{appCatalogError}</p>}
              {app && <label className="block text-[9px] text-slate-400">Operation<select value={String(config.operation || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ operation: event.target.value, input: {} })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose an operation</option>{app.operations.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>}
              <label className="block text-[9px] text-slate-400">Project<select value={String(config.projectId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ projectId: event.target.value, credentialId: '' })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Select a project</option>{officeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
              {Boolean(config.projectId) && Boolean(config.integration) && <label className="block text-[9px] text-slate-400">Saved connection<select value={String(config.credentialId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ credentialId: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose a saved connection</option>{credentials.map(credential => <option key={credential.id} value={credential.id}>{credential.name} · {credential.auth_type}</option>)}</select></label>}
              {Boolean(config.projectId) && Boolean(config.integration) && credentials.length === 0 && <p className="text-[9px] text-slate-500">No valid connection for this app in the project. Add one under Integrations first.</p>}
              {operation && operation.inputs.map(field => (
                <label key={field.name} className="block text-[9px] text-slate-400">{field.label}{field.required ? ' *' : ''}
                  {field.type === 'boolean'
                    ? <select value={input[field.name] === undefined ? '' : String(input[field.name])} disabled={!canManage} onChange={event => setInput(field, event.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Not set</option><option value="true">Yes</option><option value="false">No</option></select>
                    : <input value={input[field.name] === undefined ? '' : String(input[field.name])} disabled={!canManage} onChange={event => setInput(field, event.target.value)} placeholder="Text or {{ trigger.field }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/>}
                </label>
              ))}
              <p className="text-[8px] text-slate-500">Runs through the same connector engine as the workflow canvas. Actions that change something outside LaylaFlow are never retried automatically, and a failed one is not replayed.</p>
            </div>
          })()}
          {selectedNode.data.officeType === 'http_request' && <div className="space-y-2 rounded-lg border border-cyan-300/10 bg-cyan-300/[.03] p-2">
            <label className="block text-[9px] text-slate-400">HTTP method<select value={String(selectedNode.data.config.method || 'GET')} disabled={!canManage} onChange={event => updateSelectedConfig({ method: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['GET','POST','PUT','PATCH','DELETE'].map(method => <option key={method} value={method}>{method}</option>)}</select></label>
            <label className="block text-[9px] text-slate-400">Destination URL<input value={String(selectedNode.data.config.url || '')} disabled={!canManage} maxLength={2048} onChange={event => updateSelectedConfig({ url: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Timeout (milliseconds)<input type="number" min={1000} max={30000} step={500} value={Number(selectedNode.data.config.timeoutMs || 15000)} disabled={!canManage} onChange={event => updateSelectedConfig({ timeoutMs: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Maximum attempts (GET only)<select value={String(selectedNode.data.config.retryAttempts || 3)} disabled={!canManage} onChange={event => updateSelectedConfig({ retryAttempts: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{[1,2,3,4].map(count => <option key={count} value={count}>{count} attempt{count === 1 ? '' : 's'}</option>)}</select></label>
            <p className="text-[8px] text-slate-500">Retries only transient 408, 425, 429 and 5xx responses for GET. POST, PUT, PATCH and DELETE are never automatically replayed.</p>
          </div>}
          {selectedNode.data.officeType === 'email' && <div className="space-y-2 rounded-lg border border-cyan-300/10 bg-cyan-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-cyan-200">Email delivery</p>
            <label className="block text-[9px] text-slate-400">Provider<select value={String(selectedNode.data.config.provider || 'resend')} disabled={!canManage} onChange={event => updateSelectedConfig({ provider: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="resend">Resend</option><option value="sendgrid">SendGrid</option><option value="postmark">Postmark</option></select></label>
            <label className="block text-[9px] text-slate-400">Project<select value={String(selectedNode.data.config.projectId || '')} disabled={!canManage} onChange={event => { const project = officeProjects.find(item => item.id === event.target.value); updateSelectedConfig({ projectId: project?.id || '', credentialId: '' }) }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Select a project</option>{officeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
            {Boolean(selectedNode.data.config.projectId) && <label className="block text-[9px] text-slate-400">Provider credential<select value={String(selectedNode.data.config.credentialId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ credentialId: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose saved credential</option>{officeCredentials.filter(credential => credential.project_id === selectedNode.data.config.projectId).map(credential => <option key={credential.id} value={credential.id}>{credential.name} · {credential.auth_type}</option>)}</select></label>}
            <label className="block text-[9px] text-slate-400">From address<input type="email" value={String(selectedNode.data.config.from || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ from: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">To address(es)<input value={String(selectedNode.data.config.to || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ to: event.target.value })} placeholder="customer@example.com" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Subject<input maxLength={200} value={String(selectedNode.data.config.subject || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ subject: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Text body<textarea rows={4} maxLength={20000} value={String(selectedNode.data.config.text || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ text: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">HTML body (optional)<textarea rows={3} maxLength={50000} value={String(selectedNode.data.config.html || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ html: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <p className="text-[8px] text-slate-500">Delivery uses the selected encrypted credential. A timeout after the provider accepts the message is marked outcome-unknown and is not automatically replayed.</p>
          </div>}
          {selectedNode.data.officeType === 'assignment' && <div className="space-y-2 rounded-lg border border-orange-300/10 bg-orange-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-orange-200">Assign to a person</p>
            <label className="block text-[9px] text-slate-400">Organization member<select value={String(selectedNode.data.config.assignedToUserId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ assignedToUserId: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose an active member</option>{officeMembers.map(member => <option key={member.userId} value={member.userId || ''}>{member.displayName} · {member.role}</option>)}</select></label>
            {officeMembersError && <p role="status" className="text-[9px] text-rose-300">{officeMembersError}</p>}
            <label className="block text-[9px] text-slate-400">Task title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Task details<textarea rows={4} maxLength={8000} value={String(selectedNode.data.config.description || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ description: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
          </div>}
          {selectedNode.data.officeType === 'schedule_trigger' && <div className="space-y-2 rounded-lg border border-emerald-300/10 bg-emerald-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-emerald-200">Schedule</p>
            <label className="block text-[9px] text-slate-400">Cron expression<input maxLength={120} value={String(selectedNode.data.config.cron || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ cron: event.target.value })} placeholder="0 9 * * 1-5" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Timezone<input maxLength={80} value={String(selectedNode.data.config.timezone || 'UTC')} disabled={!canManage} onChange={event => updateSelectedConfig({ timezone: event.target.value })} placeholder="Africa/Lagos" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <p className="text-[8px] text-slate-500">Schedules are synchronized when the workflow version is published.</p>
          </div>}
          {selectedNode.data.officeType === 'event_trigger' && <div className="space-y-2 rounded-lg border border-emerald-300/10 bg-emerald-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-emerald-200">Event subscription</p>
            <label className="block text-[9px] text-slate-400">Event name<input maxLength={120} value={String(selectedNode.data.config.eventName || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ eventName: event.target.value })} placeholder="customer.created" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <p className="text-[8px] text-slate-500">Use this exact event name when dispatching to the selected Event Trigger.</p>
          </div>}
          {selectedNode.data.officeType === 'rss_trigger' && <div className="space-y-2 rounded-lg border border-emerald-300/10 bg-emerald-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-emerald-200">RSS feed</p>
            <label className="block text-[9px] text-slate-400">Feed URL (HTTPS)<input maxLength={2000} value={String(selectedNode.data.config.feedUrl || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ feedUrl: event.target.value })} placeholder="https://example.com/feed.xml" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Poll interval<select value={String(selectedNode.data.config.intervalMinutes || 60)} disabled={!canManage} onChange={event => updateSelectedConfig({ intervalMinutes: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{[15, 30, 60, 120, 240, 720, 1440].map(minutes => <option key={minutes} value={minutes}>{minutes >= 1440 ? 'daily' : minutes >= 60 ? `every ${minutes / 60}h` : `every ${minutes}m`}</option>)}</select></label>
            <p className="text-[8px] text-slate-500">The office polls the feed on this interval, deduplicates items by guid/link and starts one run per new item with clean fields (title, summary, author, image, published time).</p>
          </div>}
          {['condition', 'decision'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-amber-200">Boolean decision</p>
            <label className="block text-[9px] text-slate-400">Value expression<input value={String(selectedNode.data.config.value || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ value: event.target.value })} placeholder="{{ trigger.status }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Comparison<select value={String(selectedNode.data.config.operator || 'equals')} disabled={!canManage} onChange={event => updateSelectedConfig({ operator: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['equals','not_equals','exists','not_exists','contains','greater_than','less_than'].map(op => <option key={op} value={op}>{op.replaceAll('_',' ')}</option>)}</select></label>
            <label className="block text-[9px] text-slate-400">Compare against<input value={String(selectedNode.data.config.compareTo ?? '')} disabled={!canManage} onChange={event => updateSelectedConfig({ compareTo: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <p className="text-[8px] text-slate-500">Connect the True and False ports separately. Only the matching branch executes.</p>
          </div>}
          {selectedNode.data.officeType === 'switch' && <div className="space-y-2 rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-amber-200">Switch routing</p>
            <label className="block text-[9px] text-slate-400">Value expression<input value={String(selectedNode.data.config.value || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ value: event.target.value })} placeholder="{{ trigger.status }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            <div className="space-y-2">
              {((Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : []) as unknown[]).map((entry, index) => {
                const current = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {}
                return <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-1.5 rounded-lg bg-black/20 p-2">
                  <label className="min-w-0 text-[8px] text-slate-500">Port {index + 1}<input value={String(current.label || `Case ${index + 1}`)} disabled={!canManage} onChange={event => {
                    const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : [])] as Array<Record<string, unknown>>
                    cases[index] = { ...current, label: event.target.value }
                    updateSelectedConfig({ cases })
                  }} className="mt-1 w-full rounded border border-white/10 bg-slate-900 px-2 py-1.5 text-[9px] text-white"/></label>
                  <label className="min-w-0 text-[8px] text-slate-500">Equals<input value={String(current.value ?? '')} disabled={!canManage} onChange={event => {
                    const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : [])] as Array<Record<string, unknown>>
                    cases[index] = { ...current, value: event.target.value }
                    updateSelectedConfig({ cases })
                  }} className="mt-1 w-full rounded border border-white/10 bg-slate-900 px-2 py-1.5 font-mono text-[9px] text-white"/></label>
                  <button type="button" disabled={!canManage} aria-label={`Remove switch case ${index + 1}`} onClick={() => {
                    const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : [])].filter((_item, itemIndex) => itemIndex !== index)
                    updateSelectedConfig({ cases })
                  }} className="self-end rounded border border-rose-300/15 px-2 py-1.5 text-[9px] text-rose-300">×</button>
                </div>
              })}
              <button type="button" disabled={!canManage || (Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases.length : 0) >= 20} onClick={() => {
                const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : []), { label: `Case ${(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases.length : 0) + 1}`, value: '' }]
                updateSelectedConfig({ cases })
              }} className="rounded-md border border-amber-300/20 px-2.5 py-1.5 text-[9px] text-amber-200 disabled:opacity-40">Add switch case</button>
            </div>
            <p className="text-[8px] text-slate-500">Each row creates a typed case output. Unmatched values use Default.</p>
          </div>}
          {selectedNode.data.officeType === 'classifier' && <div className="space-y-2 rounded-lg border border-fuchsia-300/10 bg-fuchsia-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-fuchsia-200">AI classification</p>
            <label className="block text-[9px] text-slate-400">Default label<input maxLength={120} value={String(selectedNode.data.config.defaultLabel || 'unclassified')} disabled={!canManage} onChange={event => updateSelectedConfig({ defaultLabel: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <div className="space-y-2">
              {((Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : []) as unknown[]).map((entry, index) => {
                const current = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {}
                return <div key={index} className="flex items-center gap-2 rounded-lg bg-black/20 p-2">
                  <span className="w-14 shrink-0 text-[8px] text-slate-500">Case {index + 1}</span>
                  <input aria-label={`Classifier label ${index + 1}`} maxLength={120} value={String(current.label || '')} disabled={!canManage} onChange={event => {
                    const rules = [...(Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : [])] as Array<Record<string, unknown>>
                    rules[index] = { ...current, label: event.target.value }
                    updateSelectedConfig({ rules })
                  }} className="min-w-0 flex-1 rounded border border-white/10 bg-slate-900 px-2 py-1.5 text-[9px] text-white"/>
                  <button type="button" disabled={!canManage} aria-label={`Remove classifier label ${index + 1}`} onClick={() => {
                    const rules = [...(Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : [])].filter((_item, itemIndex) => itemIndex !== index)
                    updateSelectedConfig({ rules })
                  }} className="rounded border border-rose-300/15 px-2 py-1.5 text-[9px] text-rose-300">×</button>
                </div>
              })}
              <button type="button" disabled={!canManage || (Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules.length : 0) >= 20} onClick={() => {
                const rules = [...(Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : []), { label: '' }]
                updateSelectedConfig({ rules })
              }} className="rounded-md border border-fuchsia-300/20 px-2.5 py-1.5 text-[9px] text-fuchsia-200 disabled:opacity-40">Add allowed label</button>
            </div>
            <p className="text-[8px] leading-4 text-slate-500">The assigned AI Employee may return only one of these labels. Each label creates a typed case output; unrecognized labels fail safely, and unmatched routing uses Default.</p>
          </div>}
          {selectedNode.data.officeType === 'approval' && <div className="space-y-2 rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-2" data-testid="office-approval-config">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-amber-200">Human sign-off</p>
            <label className="block text-[9px] text-slate-400">Message for the reviewer<textarea maxLength={4000} rows={3} value={String(selectedNode.data.config.message || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ message: event.target.value })} placeholder="What should the manager check before approving?" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Expires in (minutes, 5–20160, blank = never expires)<input type="number" min={5} max={20160} value={typeof selectedNode.data.config.expiresInMinutes === 'number' && Number.isFinite(selectedNode.data.config.expiresInMinutes) ? String(selectedNode.data.config.expiresInMinutes) : ''} disabled={!canManage} onChange={event => {
              const raw = event.target.value.trim()
              if (raw === '') {
                const nextConfig = { ...selectedNode.data.config }; delete nextConfig.expiresInMinutes
                setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                setConfigText(JSON.stringify(nextConfig, null, 2))
                return
              }
              const minutes = Math.floor(Number(raw))
              if (!Number.isFinite(minutes) || minutes <= 0) return
              updateSelectedConfig({ expiresInMinutes: Math.min(20160, Math.max(5, minutes)) })
            }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <p className="text-[8px] leading-4 text-slate-500">When the deadline passes, the worker expires the request and the run fails with OFFICE_APPROVAL_EXPIRED — the workflow can never resume through a stale approval.</p>
          </div>}
          {['loop', 'filter'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-sky-300/10 bg-sky-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-sky-200">{selectedNode.data.officeType === 'loop' ? 'Loop over items' : 'Filter array'}</p>
            <label className="block text-[9px] text-slate-400">Array expression<input value={String(selectedNode.data.config.items || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ items: event.target.value })} placeholder="{{ trigger.items }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            {selectedNode.data.officeType === 'filter' && <>
              <label className="block text-[9px] text-slate-400">Item value path<input value={String(selectedNode.data.config.valuePath || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ valuePath: event.target.value })} placeholder="status" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
              <label className="block text-[9px] text-slate-400">Comparison<select value={String(selectedNode.data.config.operator || 'equals')} disabled={!canManage} onChange={event => updateSelectedConfig({ operator: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['equals','not_equals','contains','greater_than','less_than','exists','not_exists'].map(op => <option key={op} value={op}>{op.replaceAll('_',' ')}</option>)}</select></label>
              <label className="block text-[9px] text-slate-400">Compare against<input value={String(selectedNode.data.config.compareTo ?? '')} disabled={!canManage} onChange={event => updateSelectedConfig({ compareTo: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            </>}
            {selectedNode.data.officeType === 'loop' && <p className="text-[8px] leading-4 text-slate-500">Maps each item with loop.item and loop.index. Maximum 200 items per run.</p>}
          </div>}
          {['store', 'retrieve'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-sky-300/10 bg-sky-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-sky-200">{selectedNode.data.officeType === 'store' ? 'Persist workflow value' : 'Retrieve workflow value'}</p>
            <label className="block text-[9px] text-slate-400">Storage key<input maxLength={160} value={String(selectedNode.data.config.key || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ key: event.target.value })} placeholder="customer:{{ trigger.customerId }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
            {selectedNode.data.officeType === 'store' && <label className="block text-[9px] text-slate-400">Value to persist<textarea rows={3} value={String(selectedNode.data.config.value || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ value: event.target.value })} placeholder="{{ trigger }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>}
            <p className="text-[8px] text-slate-500">Values are isolated by organization and workflow.</p>
          </div>}
          {selectedNode.data.officeType === 'notification' && <div className="space-y-2 rounded-lg border border-orange-300/10 bg-orange-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-orange-200">Office notification</p>
            <label className="block text-[9px] text-slate-400">Title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Message<textarea rows={3} value={String(selectedNode.data.config.message || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ message: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Severity<select value={String(selectedNode.data.config.severity || 'info')} disabled={!canManage} onChange={event => updateSelectedConfig({ severity: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['info','success','warning','error'].map(item => <option key={item} value={item}>{item}</option>)}</select></label>
          </div>}
          {selectedNode.data.officeType === 'approval' && <div className="space-y-2 rounded-lg border border-orange-300/10 bg-orange-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-orange-200">Human approval checkpoint</p>
            <label className="block text-[9px] text-slate-400">Approval title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Review context<textarea rows={3} value={String(selectedNode.data.config.message || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ message: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
          </div>}
          {selectedNode.data.officeType === 'report' && <div className="space-y-2 rounded-lg border border-slate-300/10 bg-slate-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-slate-200">Office report</p>
            <label className="block text-[9px] text-slate-400">Report title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Format<select value={String(selectedNode.data.config.format || 'plain')} disabled={!canManage} onChange={event => updateSelectedConfig({ format: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="plain">Plain text</option><option value="markdown">Markdown</option></select></label>
            <label className="block text-[9px] text-slate-400">Report body<textarea rows={5} value={String(selectedNode.data.config.body || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ body: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
          </div>}
          {selectedNode.data.officeType === 'external_api_response' && <div className="space-y-2 rounded-lg border border-slate-300/10 bg-slate-300/[.03] p-2">
            <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-slate-200">External API response</p>
            <label className="block text-[9px] text-slate-400">Response status<input type="number" min={100} max={599} value={Number(selectedNode.data.config.status || 200)} disabled={!canManage} onChange={event => updateSelectedConfig({ status: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
            <label className="block text-[9px] text-slate-400">Response body<textarea rows={4} value={String(selectedNode.data.config.body ?? selectedNode.data.config.value ?? '')} disabled={!canManage} onChange={event => updateSelectedConfig({ body: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
          </div>}
          <label className="block pt-1 text-[9px] text-slate-400">Configuration (JSON)</label>
          <textarea rows={10} value={configText} readOnly={!canManage} onChange={event => setConfigText(event.target.value)} spellCheck={false} className="w-full rounded-lg border border-white/10 bg-slate-900 p-2 font-mono text-[10px] text-slate-200"/>
          {configError && <p role="alert" className="text-[9px] text-rose-300">{configError}</p>}
          <button type="button" onClick={applyConfig} disabled={!canManage} className="w-full rounded-lg border border-violet-300/20 bg-violet-300/10 px-3 py-2 text-[10px] font-semibold text-violet-100">Apply configuration</button>
          <button type="button" onClick={onRemoveNode} className="w-full rounded-lg border border-rose-300/20 px-3 py-2 text-[10px] text-rose-200">Remove node</button>
        </div>
      ) : <p className="rounded-xl border border-dashed border-white/10 p-4 text-[10px] text-slate-500">Select a node to edit its label and configuration.</p>}
    </div>
  )
}
