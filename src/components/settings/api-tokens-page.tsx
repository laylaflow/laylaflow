'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { KeyRound, Plus, RefreshCw, Copy, Check, Trash2, ShieldAlert, Clock3 } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
import { API_TOKEN_SCOPES, MCP_MAX_ALLOWED_WORKFLOWS, type ApiTokenScope } from '@/lib/api-token-scopes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface ApiTokenRecord {
  id: string; name: string; token_prefix: string; scopes: string[]; expires_at: string | null
  last_used_at: string | null; revoked_at: string | null; created_at: string; user_id: string; mcp_runs_need_approval?: boolean
}
interface IssuedToken extends ApiTokenRecord { token: string; warning: string }
const SCOPE_GROUPS: Array<{ title: string; prefix: string }> = [
  { title: 'Projects', prefix: 'projects' }, { title: 'Workflows', prefix: 'workflows' },
  { title: 'Executions', prefix: 'executions' }, { title: 'Schedules', prefix: 'schedules' },
  { title: 'Approvals', prefix: 'approvals' }, { title: 'Integrations', prefix: 'integrations' },
  { title: 'Credentials', prefix: 'credentials' }, { title: 'Contacts', prefix: 'contacts' },
  { title: 'Conversations', prefix: 'conversations' }, { title: 'Knowledge base', prefix: 'knowledge_base' },
  { title: 'Webhooks', prefix: 'webhooks' }, { title: 'Templates', prefix: 'templates' }, { title: 'Statistics', prefix: 'stats' },
  { title: 'MCP endpoint', prefix: 'mcp' },
]

export default function ApiTokensPage() {
  const user = useAppStore(s => s.user)
  const [items, setItems] = useState<ApiTokenRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [name, setName] = useState('')
  const [expiryDays, setExpiryDays] = useState('90')
  const [scopes, setScopes] = useState<ApiTokenScope[]>(['workflows:read', 'executions:read'])
  const [workflowOptions, setWorkflowOptions] = useState<Array<{ id: string; name: string }>>([])
  const [mcpWorkflowIds, setMcpWorkflowIds] = useState<string[]>([])
  const [runsNeedApproval, setRunsNeedApproval] = useState(true)
  const [loadingWorkflows, setLoadingWorkflows] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [issued, setIssued] = useState<IssuedToken | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<ApiTokenRecord | null>(null)
  const [copied, setCopied] = useState(false)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true)
    else setLoading(true)
    try {
      const response = await api.get<ApiTokenRecord[]>('/api/v1/api-tokens')
      if (!response.success) throw new Error(response.error)
      setItems(response.data || [])
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not load API tokens')
    } finally { setLoading(false); setRefreshing(false) }
  }, [])
  useEffect(() => { if (isAdmin) void load() }, [isAdmin, load])

  const activeCount = useMemo(() => items.filter(item => !item.revoked_at && (!item.expires_at || Date.parse(item.expires_at) > Date.now())).length, [items])
  const toggleScope = (scope: ApiTokenScope) => setScopes(current => current.includes(scope) ? current.filter(value => value !== scope) : [...current, scope])
  const wantsMcpRun = scopes.includes('mcp:execute')
  useEffect(() => {
    if (!isAdmin) return
    if (!wantsMcpRun) { setMcpWorkflowIds([]); return }
    if (workflowOptions.length > 0) return
    let cancelled = false
    setLoadingWorkflows(true)
    api.get<{ data: Array<{ id: string; name: string }> }>('/api/v1/workflows?pageSize=100')
      .then(response => { if (!cancelled && response.success && response.data) setWorkflowOptions((response.data.data || []).map(item => ({ id: String(item.id), name: String(item.name) }))) })
      .catch(() => { if (!cancelled) toast.error('Could not load workflows') })
      .finally(() => { if (!cancelled) setLoadingWorkflows(false) })
    return () => { cancelled = true }
  }, [isAdmin, wantsMcpRun, workflowOptions.length])
  const toggleMcpWorkflow = (id: string) => setMcpWorkflowIds(current => current.includes(id) ? current.filter(value => value !== id) : current.length >= MCP_MAX_ALLOWED_WORKFLOWS ? current : [...current, id])

  const createToken = async () => {
    if (name.trim().length < 2) { toast.error('Enter a token name with at least 2 characters'); return }
    if (!scopes.length) { toast.error('Select at least one permission'); return }
    if (wantsMcpRun && !scopes.includes('mcp:access')) { toast.error('Running workflows through MCP also needs the MCP endpoint Access permission'); return }
    if (wantsMcpRun && mcpWorkflowIds.length === 0) { toast.error('Choose at least one workflow this token may run'); return }
    setSubmitting(true)
    try {
      const response = await api.post<IssuedToken>('/api/v1/api-tokens', { name: name.trim(), scopes, expiryDays: Number(expiryDays), ...(wantsMcpRun ? { mcpWorkflowIds, mcpRunsNeedApproval: runsNeedApproval } : {}) })
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing token response' : response.error)
      setIssued(response.data); setName(''); setMcpWorkflowIds([]); setRunsNeedApproval(true); toast.success('Service token created. Copy it now; it will not be shown again.'); await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not create token') }
    finally { setSubmitting(false) }
  }

  const revoke = async () => {
    if (!revokeTarget) return
    setSubmitting(true)
    try {
      const response = await api.delete(`/api/v1/api-tokens/${encodeURIComponent(revokeTarget.id)}`)
      if (!response.success) throw new Error(response.error)
      toast.success(`Revoked “${revokeTarget.name}”`); setRevokeTarget(null); await load(true)
    } catch (error) { toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not revoke token') }
    finally { setSubmitting(false) }
  }

  const copyToken = async () => {
    if (!issued) return
    try { await navigator.clipboard.writeText(issued.token); setCopied(true); toast.success('Token copied'); setTimeout(() => setCopied(false), 1800) }
    catch { toast.error('Clipboard access was blocked. Select and copy the token manually.') }
  }

  if (!isAdmin) return <Alert variant="destructive"><ShieldAlert className="size-4" /><AlertTitle>Admin access required</AlertTitle><AlertDescription>Only organization owners and admins can create or revoke service API tokens.</AlertDescription></Alert>

  return <div className="space-y-6">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><div className="flex items-center gap-2"><KeyRound className="size-6 text-emerald-600" /><h1 className="text-2xl font-bold">Service API tokens</h1></div><p className="mt-1 max-w-2xl text-sm text-slate-500">Create scoped, expiring credentials for server-to-server API access. Tokens are hashed at rest and shown only once.</p></div>
      <Button variant="outline" onClick={() => void load(true)} disabled={loading || refreshing}><RefreshCw className={`mr-2 size-4 ${refreshing ? 'animate-spin' : ''}`} />Refresh</Button>
    </div>
    <Alert><ShieldAlert className="size-4" /><AlertTitle>Security model</AlertTitle><AlertDescription>Choose the minimum permissions required. Unknown API routes are denied for service tokens. Do not place tokens in browser code or commit them to source control.</AlertDescription></Alert>
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <Card><CardHeader><CardTitle className="flex items-center gap-2"><Plus className="size-4" />Create service token</CardTitle><CardDescription>New tokens expire within 1–365 days.</CardDescription></CardHeader><CardContent className="space-y-4">
        <div className="space-y-2"><Label htmlFor="api-token-name">Token name</Label><Input id="api-token-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder="Production worker" /></div>
        <div className="space-y-2"><Label htmlFor="api-token-expiry">Expires after</Label><select id="api-token-expiry" value={expiryDays} onChange={event => setExpiryDays(event.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm"><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">365 days</option></select></div>
        <div className="space-y-3"><div><Label>Permissions</Label><p className="text-xs text-slate-500">Read and write are separate permissions.</p></div>{SCOPE_GROUPS.map(group => { const available = API_TOKEN_SCOPES.filter(scope => scope.startsWith(`${group.prefix}:`)); return <div key={group.prefix} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0"><span className="text-sm font-medium">{group.title}</span><div className="flex gap-3">{available.map(scope => <label key={scope} className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={scopes.includes(scope)} onChange={() => toggleScope(scope)} />{scope.endsWith(':read') ? 'Read' : scope.endsWith(':write') ? 'Write' : scope.endsWith(':execute') ? 'Run workflows' : 'Access'}</label>)}</div></div> })}</div>
        {wantsMcpRun && <div className="space-y-2 rounded-md border p-3"><div><Label>Workflows this token may run</Label><p className="text-xs text-slate-500">MCP clients can only start the workflows you tick here, and only while they are active. Up to {MCP_MAX_ALLOWED_WORKFLOWS}. Also tick MCP endpoint Access.</p></div>{loadingWorkflows ? <p className="text-xs text-slate-500">Loading workflows…</p> : workflowOptions.length === 0 ? <p className="text-xs text-slate-500">No workflows found in this organization.</p> : <div className="max-h-48 space-y-1 overflow-y-auto">{workflowOptions.map(workflow => <label key={workflow.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mcpWorkflowIds.includes(workflow.id)} onChange={() => toggleMcpWorkflow(workflow.id)} /><span className="truncate">{workflow.name}</span></label>)}</div>}<p className="text-xs text-slate-500">{mcpWorkflowIds.length} selected</p><label className="flex items-start gap-2 border-t pt-3 text-sm"><input type="checkbox" className="mt-1" checked={runsNeedApproval} onChange={event => setRunsNeedApproval(event.target.checked)} /><span><span className="font-medium">Runs need approval</span><span className="block text-xs text-slate-500">Each run an MCP client asks for waits in the Approvals inbox until an owner or admin approves it. Recommended. Turn off only for clients you fully trust.</span></span></label></div>}
        <Button className="w-full" onClick={() => void createToken()} disabled={submitting || scopes.length === 0}><Plus className="mr-2 size-4" />{submitting ? 'Creating…' : 'Create token'}</Button>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Existing tokens</CardTitle><CardDescription>{activeCount} active · {items.length} total shown (maximum 100)</CardDescription></CardHeader><CardContent>
        {loading ? <p className="py-8 text-center text-sm text-slate-500">Loading service tokens…</p> : items.length === 0 ? <div className="py-10 text-center"><KeyRound className="mx-auto mb-3 size-8 text-slate-300" /><p className="font-medium">No service tokens yet</p><p className="mt-1 text-sm text-slate-500">Create a token for your first server integration.</p></div> : <div className="space-y-3">{items.map(item => { const expired = Boolean(item.expires_at && Date.parse(item.expires_at) <= Date.now()); const disabled = Boolean(item.revoked_at) || expired; return <div key={item.id} className="rounded-lg border p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate font-medium">{item.name}</p><p className="mt-1 font-mono text-xs text-slate-500">{item.token_prefix}••••••••</p></div><Badge variant={disabled ? 'outline' : 'default'}>{item.revoked_at ? 'Revoked' : expired ? 'Expired' : 'Active'}</Badge></div><div className="mt-3 flex flex-wrap gap-1">{item.scopes.map(scope => <Badge variant="secondary" key={scope} className="text-[10px]">{scope}</Badge>)}{item.scopes.includes('mcp:execute') && <Badge variant="outline" className="text-[10px]">{item.mcp_runs_need_approval ? 'Runs need approval' : 'Runs start immediately'}</Badge>}</div><div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500"><span className="flex items-center gap-1"><Clock3 className="size-3" />Expires {item.expires_at ? new Date(item.expires_at).toLocaleDateString() : 'never'}</span><span>Last used {item.last_used_at ? new Date(item.last_used_at).toLocaleString() : 'Never'}</span></div>{!disabled && <div className="mt-3 flex justify-end"><Button variant="destructive" size="sm" onClick={() => setRevokeTarget(item)}><Trash2 className="mr-2 size-3.5" />Revoke</Button></div>}</div> })}</div>}
      </CardContent></Card>
    </div>
    <Dialog open={Boolean(issued)} onOpenChange={open => { if (!open) setIssued(null) }}><DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle>Copy your new service token</DialogTitle><DialogDescription>This is the only time the full token will be displayed. Close this dialog only after storing it in a secure secret manager.</DialogDescription></DialogHeader>{issued && <div className="space-y-3"><Alert><ShieldAlert className="size-4" /><AlertTitle>Store it securely</AlertTitle><AlertDescription>{issued.warning}</AlertDescription></Alert><div className="break-all rounded-md border bg-slate-50 p-3 font-mono text-sm">{issued.token}</div><div className="flex flex-wrap gap-2">{issued.scopes.map(scope => <Badge key={scope} variant="secondary">{scope}</Badge>)}</div><Button className="w-full" onClick={() => void copyToken()}>{copied ? <Check className="mr-2 size-4" /> : <Copy className="mr-2 size-4" />}{copied ? 'Copied' : 'Copy token'}</Button></div>}<DialogFooter><Button variant="outline" onClick={() => setIssued(null)}>I’ve stored the token</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(revokeTarget)} onOpenChange={open => { if (!open && !submitting) setRevokeTarget(null) }}><DialogContent><DialogHeader><DialogTitle>Revoke service token?</DialogTitle><DialogDescription>“{revokeTarget?.name}” will stop authenticating new requests immediately. This cannot be undone.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRevokeTarget(null)} disabled={submitting}>Cancel</Button><Button variant="destructive" onClick={() => void revoke()} disabled={submitting}>{submitting ? 'Revoking…' : 'Revoke token'}</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
