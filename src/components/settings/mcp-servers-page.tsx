'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plug, Plus, RefreshCw, ShieldAlert, Trash2, Search, Check, X } from 'lucide-react'
import { toast } from 'sonner'
import { MCP_PENDING_CHANGED_EVENT } from '@/lib/use-pending-mcp-requests'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
import { mergeToolRows, previewArguments, suggestServerKey, type DiscoveredTool, type ToolGrant } from '@/lib/mcp-tool-rows'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface McpServer {
  id: string; name: string; key: string; description: string; server_url: string
  auth_type: 'none' | 'bearer_token' | 'api_key' | 'oauth'; auth_header_name: string | null
  status: 'active' | 'disabled'; hasCredential: boolean; updated_at: string
}
interface CallRequest {
  id: string; tool_name: string; arguments: unknown; status: string; requested_by: string | null
  outcome_summary: string | null; expires_at: string; created_at: string; proposed_by_agent_run_id?: string | null
  requestedByYou?: boolean; self_approved?: boolean
}
interface DecisionResult { id: string; status: string; text?: string; isError?: boolean; truncated?: boolean }

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : fallback

export default function McpServersPage() {
  const user = useAppStore(s => s.user)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const requestedServerId = useAppStore(s => s.currentPageParams?.serverId)
  const [servers, setServers] = useState<McpServer[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<McpServer | null>(null)
  const [busy, setBusy] = useState(false)

  const loadServers = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.get<McpServer[]>('/api/v1/mcp-servers')
      if (!response.success) throw new Error(response.error)
      setServers(response.data || [])
    } catch (error) { toast.error(errorMessage(error, 'Could not load MCP servers')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { if (isAdmin) void loadServers() }, [isAdmin, loadServers])
  // Back from the provider's sign-in page: show the result once and clean the address bar.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const result = params.get('mcp_oauth')
    if (!result) return
    const message = params.get('message'); const serverId = params.get('server')
    window.history.replaceState(null, '', window.location.pathname)
    if (result === 'success') { toast.success('Connected. Discover the tools to continue.'); if (serverId) setSelectedId(serverId) }
    else toast.error(message || 'Sign-in was not completed')
  }, [])
  // Arriving from the Approvals inbox or a notification: open that server once it has loaded.
  useEffect(() => { if (requestedServerId && servers.some(s => s.id === requestedServerId)) setSelectedId(requestedServerId) }, [requestedServerId, servers])

  const selected = useMemo(() => servers.find(s => s.id === selectedId) ?? null, [servers, selectedId])

  const setStatus = async (server: McpServer, status: 'active' | 'disabled') => {
    setBusy(true)
    try {
      const response = await api.patch(`/api/v1/mcp-servers/${encodeURIComponent(server.id)}`, { status })
      if (!response.success) throw new Error(response.error)
      toast.success(status === 'active' ? 'Server enabled' : 'Server disabled'); await loadServers()
    } catch (error) { toast.error(errorMessage(error, 'Could not update the server')) }
    finally { setBusy(false) }
  }

  const remove = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      const response = await api.delete(`/api/v1/mcp-servers/${encodeURIComponent(deleteTarget.id)}`)
      if (!response.success) throw new Error(response.error)
      toast.success(`Removed “${deleteTarget.name}”`)
      if (selectedId === deleteTarget.id) setSelectedId(null)
      setDeleteTarget(null); await loadServers()
    } catch (error) { toast.error(errorMessage(error, 'Could not remove the server')) }
    finally { setBusy(false) }
  }

  if (!isAdmin) return <Alert variant="destructive"><ShieldAlert className="size-4" /><AlertTitle>Admin access required</AlertTitle><AlertDescription>Only organization owners and admins can manage MCP servers.</AlertDescription></Alert>

  return <div className="space-y-6">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><div className="flex items-center gap-2"><Plug className="size-6 text-emerald-600" /><h1 className="text-2xl font-bold">MCP servers</h1></div>
        <p className="mt-1 max-w-2xl text-sm text-slate-500">Connect external MCP servers so LaylaFlow can use their tools. Nothing runs until you enable a tool. Tools that can change data wait for your approval.</p></div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => void loadServers()} disabled={loading}><RefreshCw className={`mr-2 size-4 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
        <Button onClick={() => setAdding(true)}><Plus className="mr-2 size-4" />Add server</Button>
      </div>
    </div>
    <Alert><ShieldAlert className="size-4" /><AlertTitle>Treat remote servers as untrusted</AlertTitle><AlertDescription>Tool names and descriptions come from the remote server and may be misleading. A server’s own “read-only” claim is shown for information only. You decide which tools are enabled and which are safe to run without approval.</AlertDescription></Alert>

    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <Card><CardHeader><CardTitle>Registered servers</CardTitle><CardDescription>{servers.length} of 25 used</CardDescription></CardHeader><CardContent>
        {loading ? <p className="py-8 text-center text-sm text-slate-500">Loading…</p> : servers.length === 0
          ? <div className="py-10 text-center"><Plug className="mx-auto mb-3 size-8 text-slate-300" /><p className="font-medium">No MCP servers yet</p><p className="mt-1 text-sm text-slate-500">Add a server to discover its tools.</p></div>
          : <div className="space-y-2">{servers.map(server => <button key={server.id} type="button" onClick={() => setSelectedId(server.id)} className={`w-full rounded-lg border p-3 text-left transition hover:bg-slate-50 ${selectedId === server.id ? 'border-emerald-500 bg-emerald-50/40' : ''}`}>
            <div className="flex items-start justify-between gap-2"><p className="truncate font-medium">{server.name}</p><Badge variant={server.status === 'active' ? 'default' : 'outline'}>{server.status === 'active' ? 'Active' : 'Disabled'}</Badge></div>
            <p className="mt-1 truncate font-mono text-xs text-slate-500">{server.server_url}</p>
          </button>)}</div>}
      </CardContent></Card>

      {selected ? <ServerDetail key={selected.id} server={selected} busy={busy} onToggle={() => void setStatus(selected, selected.status === 'active' ? 'disabled' : 'active')} onDelete={() => setDeleteTarget(selected)} />
        : <Card><CardContent className="py-16 text-center text-sm text-slate-500">Select a server to manage its tools and approval requests.</CardContent></Card>}
    </div>

    <AddServerDialog open={adding} onClose={() => setAdding(false)} onCreated={async (id) => { setAdding(false); await loadServers(); setSelectedId(id) }} />
    <Dialog open={Boolean(deleteTarget)} onOpenChange={open => { if (!open && !busy) setDeleteTarget(null) }}><DialogContent><DialogHeader><DialogTitle>Remove MCP server?</DialogTitle><DialogDescription>“{deleteTarget?.name}”, its stored credential, its tool settings and its pending requests will be deleted. This cannot be undone.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={busy}>Cancel</Button><Button variant="destructive" onClick={() => void remove()} disabled={busy}>{busy ? 'Removing…' : 'Remove server'}</Button></DialogFooter></DialogContent></Dialog>
  </div>
}

function AddServerDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  const [url, setUrl] = useState('')
  const [description, setDescription] = useState('')
  const [authType, setAuthType] = useState<'none' | 'bearer_token' | 'api_key' | 'oauth'>('none')
  const [headerName, setHeaderName] = useState('X-API-Key')
  const [secret, setSecret] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => { if (!keyTouched) setKey(suggestServerKey(name)) }, [name, keyTouched])
  useEffect(() => { if (!open) { setName(''); setKey(''); setKeyTouched(false); setUrl(''); setDescription(''); setAuthType('none'); setHeaderName('X-API-Key'); setSecret('') } }, [open])

  const submit = async () => {
    if (!name.trim()) { toast.error('Enter a name'); return }
    if (!url.trim().startsWith('https://')) { toast.error('The server address must start with https://'); return }
    if (authType !== 'none' && authType !== 'oauth' && !secret) { toast.error('Enter the credential for this authentication type'); return }
    setSubmitting(true)
    try {
      const response = await api.post<McpServer>('/api/v1/mcp-servers', {
        name: name.trim(), key, description, serverUrl: url.trim(), authType,
        ...(authType === 'api_key' ? { authHeaderName: headerName } : {}),
        ...(authType !== 'none' && authType !== 'oauth' ? { secret } : {}),
      })
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing response' : response.error)
      toast.success('MCP server added. Discover its tools next.'); await onCreated(response.data.id)
    } catch (error) { toast.error(errorMessage(error, 'Could not add the server')) }
    finally { setSubmitting(false) }
  }

  return <Dialog open={open} onOpenChange={o => { if (!o && !submitting) onClose() }}><DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>Add MCP server</DialogTitle><DialogDescription>Only public https servers are allowed. The credential is encrypted and never shown again.</DialogDescription></DialogHeader>
    <div className="space-y-3">
      <div className="space-y-1"><Label htmlFor="mcp-name">Name</Label><Input id="mcp-name" value={name} onChange={e => setName(e.target.value)} maxLength={120} placeholder="Company knowledge base" /></div>
      <div className="space-y-1"><Label htmlFor="mcp-key">Key</Label><Input id="mcp-key" value={key} onChange={e => { setKeyTouched(true); setKey(e.target.value) }} maxLength={80} placeholder="company-kb" /><p className="text-xs text-slate-500">Lowercase letters, digits, hyphens and underscores.</p></div>
      <div className="space-y-1"><Label htmlFor="mcp-url">Server address</Label><Input id="mcp-url" value={url} onChange={e => setUrl(e.target.value)} maxLength={500} placeholder="https://mcp.example.com/mcp" /></div>
      <div className="space-y-1"><Label htmlFor="mcp-desc">Description (optional)</Label><Input id="mcp-desc" value={description} onChange={e => setDescription(e.target.value)} maxLength={2000} /></div>
      <div className="space-y-1"><Label htmlFor="mcp-auth">Authentication</Label><select id="mcp-auth" value={authType} onChange={e => setAuthType(e.target.value as typeof authType)} className="h-10 w-full rounded-md border bg-background px-3 text-sm"><option value="none">None</option><option value="bearer_token">Bearer token</option><option value="api_key">API key in a header</option><option value="oauth">Sign in with OAuth</option></select></div>
      {authType === 'oauth' && <p className="text-xs text-slate-500">After adding the server, an owner or admin connects it once for the whole organization.</p>}
      {authType === 'api_key' && <div className="space-y-1"><Label htmlFor="mcp-header">Header name</Label><Input id="mcp-header" value={headerName} onChange={e => setHeaderName(e.target.value)} maxLength={64} /></div>}
      {authType !== 'none' && authType !== 'oauth' && <div className="space-y-1"><Label htmlFor="mcp-secret">{authType === 'bearer_token' ? 'Bearer token' : 'API key'}</Label><Input id="mcp-secret" type="password" autoComplete="off" value={secret} onChange={e => setSecret(e.target.value)} maxLength={4096} /></div>}
    </div>
    <DialogFooter><Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button><Button onClick={() => void submit()} disabled={submitting}>{submitting ? 'Adding…' : 'Add server'}</Button></DialogFooter>
  </DialogContent></Dialog>
}

interface OAuthStatus { connected: boolean; status: 'not_connected' | 'connected' | 'needs_reconnect'; issuerHost?: string; connectedAt?: string; connectedByYou?: boolean }

function OAuthPanel({ server }: { server: McpServer }) {
  const user = useAppStore(s => s.user)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const url = `/api/v1/mcp-servers/${encodeURIComponent(server.id)}/oauth`
  const [status, setStatus] = useState<OAuthStatus | null>(null)
  const [dialog, setDialog] = useState<'connect' | 'disconnect' | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const load = useCallback(async () => {
    try { const r = await api.get<OAuthStatus>(url); if (r.success && r.data) setStatus(r.data) } catch { /* shown as unknown */ }
  }, [url])
  useEffect(() => { const t = setTimeout(() => { void load() }, 0); return () => clearTimeout(t) }, [load])

  const connect = async () => {
    setWorking(true); setProblem(null)
    try {
      const r = await api.post<{ authorizationUrl: string }>(url, clientId.trim() ? { clientId: clientId.trim(), ...(clientSecret ? { clientSecret } : {}) } : {})
      if (!r.success || !r.data) throw new Error(r.success ? 'Missing response' : r.error)
      window.location.assign(r.data.authorizationUrl)
    } catch (error) {
      const message = errorMessage(error, 'Could not start the sign-in')
      setProblem(message); if (/client ID/i.test(message)) setAdvanced(true)
      setWorking(false)
    }
  }
  const disconnect = async () => {
    setWorking(true)
    try {
      const r = await api.delete(url)
      if (!r.success) throw new Error(r.error)
      toast.success('Disconnected'); setDialog(null); await load()
    } catch (error) { toast.error(errorMessage(error, 'Could not disconnect')) }
    finally { setWorking(false) }
  }

  const state = status?.status ?? 'not_connected'
  const label = state === 'connected' ? 'Connected' : state === 'needs_reconnect' ? 'Needs to be reconnected' : 'Not connected'
  return <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-2"><div><CardTitle>OAuth sign-in</CardTitle>
    <CardDescription>One connection for the whole organization, made by an owner or admin.</CardDescription></div>
    <Badge variant={state === 'connected' ? 'secondary' : 'outline'} className={state === 'needs_reconnect' ? 'border-amber-500 text-amber-700' : ''}>{label}</Badge></div></CardHeader>
    <CardContent className="space-y-3 text-sm text-slate-600">
      {state === 'connected' && <p>Signed in through {status?.issuerHost}{status?.connectedAt ? ` on ${new Date(status.connectedAt).toLocaleDateString()}` : ''}. Tools use this sign-in; it renews itself when needed.</p>}
      {state === 'needs_reconnect' && <p className="text-amber-700">The sign-in expired or was revoked. Tools for this server cannot run until an owner or admin connects it again.</p>}
      {state === 'not_connected' && <p>Tools for this server cannot run until an owner or admin connects it.</p>}
      {isAdmin ? <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => { setProblem(null); setDialog('connect') }} disabled={server.status !== 'active'}>{state === 'connected' ? 'Reconnect' : 'Connect'}</Button>
        {state !== 'not_connected' && <Button size="sm" variant="outline" onClick={() => setDialog('disconnect')}>Disconnect</Button>}
      </div> : <p className="text-xs text-slate-500">Only an owner or admin can connect or disconnect this server.</p>}
    </CardContent>

    <Dialog open={dialog === 'connect'} onOpenChange={o => { if (!o && !working) setDialog(null) }}><DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle>Connect {server.name}</DialogTitle><DialogDescription>You will sign in on the service&apos;s own page and then come back here.</DialogDescription></DialogHeader>
      <Alert><ShieldAlert className="size-4" /><AlertTitle>Everyone in this organization uses your sign-in</AlertTitle><AlertDescription>The remote service will see your identity and permissions for every tool call made through this connection, including calls from workflows and AI agents. Connect with an account that has only the access the organization should have.</AlertDescription></Alert>
      {problem && <p role="alert" className="text-sm text-red-600">{problem}</p>}
      <div className="space-y-2">
        <button type="button" className="text-xs text-slate-600 underline" onClick={() => setAdvanced(a => !a)}>{advanced ? 'Hide' : 'Show'} client ID options</button>
        {advanced && <div className="space-y-2 rounded-md border p-3">
          <p className="text-xs text-slate-500">LaylaFlow registers itself automatically when the service supports it. If it does not, enter a client ID you created with the provider. Redirect address to allow: <span className="break-all font-mono">{typeof window !== 'undefined' ? window.location.origin : ''}/api/v1/mcp-oauth/callback</span></p>
          <div className="space-y-1"><Label htmlFor="mcp-client-id">Client ID</Label><Input id="mcp-client-id" value={clientId} onChange={e => setClientId(e.target.value)} maxLength={512} autoComplete="off" /></div>
          <div className="space-y-1"><Label htmlFor="mcp-client-secret">Client secret (optional)</Label><Input id="mcp-client-secret" type="password" value={clientSecret} onChange={e => setClientSecret(e.target.value)} maxLength={512} autoComplete="off" /></div>
        </div>}
      </div>
      <DialogFooter><Button variant="outline" onClick={() => setDialog(null)} disabled={working}>Cancel</Button><Button onClick={() => void connect()} disabled={working || (!!clientSecret && !clientId.trim())}>{working ? 'Opening…' : 'Continue to sign in'}</Button></DialogFooter>
    </DialogContent></Dialog>

    <Dialog open={dialog === 'disconnect'} onOpenChange={o => { if (!o && !working) setDialog(null) }}><DialogContent className="sm:max-w-md">
      <DialogHeader><DialogTitle>Disconnect {server.name}?</DialogTitle><DialogDescription>The stored sign-in is deleted. Workflows and agents that use this server will fail until it is connected again.</DialogDescription></DialogHeader>
      <DialogFooter><Button variant="outline" onClick={() => setDialog(null)} disabled={working}>Cancel</Button><Button variant="destructive" onClick={() => void disconnect()} disabled={working}>{working ? 'Disconnecting…' : 'Disconnect'}</Button></DialogFooter>
    </DialogContent></Dialog>
  </Card>
}

function ServerDetail({ server, busy, onToggle, onDelete }: { server: McpServer; busy: boolean; onToggle: () => void; onDelete: () => void }) {
  const base = `/api/v1/mcp-servers/${encodeURIComponent(server.id)}`
  const [tools, setTools] = useState<DiscoveredTool[]>([])
  const [grants, setGrants] = useState<ToolGrant[]>([])
  const [discoverMessage, setDiscoverMessage] = useState<string | null>(null)
  const [discovering, setDiscovering] = useState(false)
  const [savingTool, setSavingTool] = useState<string | null>(null)
  const [requests, setRequests] = useState<CallRequest[]>([])
  const [loadingRequests, setLoadingRequests] = useState(false)
  // false: someone else can approve what you queued; true: you are the only reviewer; null: not needed.
  const [soleReviewer, setSoleReviewer] = useState<boolean | null>(null)
  const [decide, setDecide] = useState<{ request: CallRequest; decision: 'approve' | 'reject' } | null>(null)
  const [deciding, setDeciding] = useState(false)
  const [result, setResult] = useState<DecisionResult | null>(null)

  const loadGrants = useCallback(async () => {
    try {
      const response = await api.get<{ grants: ToolGrant[] }>(`${base}/tool-grants`)
      if (!response.success) throw new Error(response.error)
      setGrants(response.data?.grants || [])
    } catch (error) { toast.error(errorMessage(error, 'Could not load tool settings')) }
  }, [base])
  const loadRequests = useCallback(async () => {
    setLoadingRequests(true)
    try {
      const response = await api.get<{ requests: CallRequest[]; soleReviewer?: boolean | null }>(`${base}/requests`)
      if (!response.success) throw new Error(response.error)
      setRequests(response.data?.requests || [])
      setSoleReviewer(typeof response.data?.soleReviewer === 'boolean' ? response.data.soleReviewer : null)
    } catch (error) { toast.error(errorMessage(error, 'Could not load requests')) }
    finally { setLoadingRequests(false) }
  }, [base])
  useEffect(() => { void loadGrants(); void loadRequests() }, [loadGrants, loadRequests])

  const rows = useMemo(() => mergeToolRows(tools, grants), [tools, grants])

  const discover = async () => {
    setDiscovering(true); setDiscoverMessage(null)
    try {
      const response = await api.post<{ reachable: boolean; error?: string; tools: DiscoveredTool[] }>(`${base}/tools`)
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing response' : response.error)
      if (!response.data.reachable) { setDiscoverMessage(response.data.error || 'Could not connect'); setTools([]) }
      else { setTools(response.data.tools); setDiscoverMessage(`${response.data.tools.length} tool(s) found`) }
    } catch (error) { toast.error(errorMessage(error, 'Could not discover tools')) }
    finally { setDiscovering(false) }
  }

  const saveGrant = async (toolName: string, enabled: boolean, readOnly: boolean, agentMayPropose = false) => {
    setSavingTool(toolName)
    try {
      const response = await api.put(`${base}/tool-grants`, { toolName, enabled, readOnly: enabled ? readOnly : false, agentMayPropose: enabled && !readOnly && agentMayPropose })
      if (!response.success) throw new Error(response.error)
      await loadGrants()
    } catch (error) { toast.error(errorMessage(error, 'Could not save the tool setting')) }
    finally { setSavingTool(null) }
  }

  const submitDecision = async () => {
    if (!decide) return
    setDeciding(true)
    try {
      const response = await api.post<DecisionResult>(`${base}/requests/${encodeURIComponent(decide.request.id)}`, { decision: decide.decision })
      if (!response.success || !response.data) throw new Error(response.success ? 'Missing response' : response.error)
      if (decide.decision === 'approve') setResult(response.data); else toast.success('Request rejected')
      setDecide(null); await loadRequests()
    } catch (error) { toast.error(errorMessage(error, 'Could not record the decision')); await loadRequests(); setDecide(null) }
    finally { setDeciding(false); window.dispatchEvent(new Event(MCP_PENDING_CHANGED_EVENT)) }
  }

  const pending = requests.filter(r => r.status === 'pending')

  return <div className="space-y-4">
    <Card><CardHeader><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><CardTitle className="truncate">{server.name}</CardTitle><CardDescription className="break-all font-mono text-xs">{server.server_url}</CardDescription></div>
      <div className="flex gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={onToggle}>{server.status === 'active' ? 'Disable' : 'Enable'}</Button><Button variant="destructive" size="sm" disabled={busy} onClick={onDelete}><Trash2 className="mr-2 size-3.5" />Remove</Button></div></div></CardHeader>
      <CardContent className="space-y-1 text-sm text-slate-600">
        {server.description && <p>{server.description}</p>}
        <p>Authentication: {server.auth_type === 'none' ? 'None' : server.auth_type === 'bearer_token' ? 'Bearer token' : server.auth_type === 'oauth' ? 'OAuth (one connection for the organization)' : `API key (${server.auth_header_name})`}{server.hasCredential ? ' · credential stored' : ''}</p>
        {server.status !== 'active' && <p className="text-amber-700">This server is disabled. No tool can run.</p>}
      </CardContent></Card>

    {server.auth_type === 'oauth' && <OAuthPanel server={server} />}

    <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-2"><div><CardTitle>Tools</CardTitle><CardDescription>Enable only what you need. “Run without approval” is for tools that never change data.</CardDescription></div>
      <Button variant="outline" size="sm" onClick={() => void discover()} disabled={discovering || server.status !== 'active'}><Search className={`mr-2 size-4 ${discovering ? 'animate-pulse' : ''}`} />{discovering ? 'Connecting…' : 'Discover tools'}</Button></div></CardHeader>
      <CardContent className="space-y-3">
        {discoverMessage && <p className="text-xs text-slate-500">{discoverMessage}</p>}
        {rows.length === 0 ? <p className="py-4 text-center text-sm text-slate-500">No tools yet. Choose “Discover tools” to ask the server what it offers.</p>
          : rows.map(row => <div key={row.name} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0"><p className="truncate font-mono text-sm font-medium">{row.name}</p>{row.title && <p className="text-xs text-slate-500">{row.title}</p>}</div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={row.enabled} disabled={savingTool === row.name} onChange={e => void saveGrant(row.name, e.target.checked, row.readOnly, row.agentMayPropose)} />Enabled</label>
                <label className={`flex items-center gap-1.5 text-xs ${row.enabled ? '' : 'opacity-50'}`}><input type="checkbox" checked={row.readOnly} disabled={!row.enabled || savingTool === row.name} onChange={e => void saveGrant(row.name, true, e.target.checked)} />Run without approval (read-only)</label>
                {row.enabled && !row.readOnly && <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={row.agentMayPropose} disabled={savingTool === row.name} onChange={e => void saveGrant(row.name, true, false, e.target.checked)} />Let AI agents propose it (a person still approves)</label>}
              </div>
            </div>
            {row.description && <p className="mt-2 whitespace-pre-wrap break-words text-xs text-slate-600">{row.description}</p>}
            <div className="mt-2 flex flex-wrap gap-1">
              {row.serverClaimsReadOnly && <Badge variant="outline" className="text-[10px]">Server claims read-only (unverified)</Badge>}
              {!row.discovered && <Badge variant="outline" className="text-[10px]">Not listed by the server anymore</Badge>}
              {row.enabled && !row.readOnly && <Badge variant="secondary" className="text-[10px]">Needs approval</Badge>}
              {row.enabled && !row.readOnly && row.agentMayPropose && <Badge variant="outline" className="text-[10px]">Agents can propose</Badge>}
            </div>
          </div>)}
      </CardContent></Card>

    <Card><CardHeader><div className="flex items-center justify-between gap-2"><div><CardTitle>Approval requests</CardTitle><CardDescription>{pending.length} waiting · requests expire after 24 hours</CardDescription></div><Button variant="outline" size="sm" onClick={() => void loadRequests()} disabled={loadingRequests}><RefreshCw className={`mr-2 size-4 ${loadingRequests ? 'animate-spin' : ''}`} />Refresh</Button></div></CardHeader>
      <CardContent className="space-y-3">
        {requests.length === 0 ? <p className="py-4 text-center text-sm text-slate-500">No requests yet.</p> : requests.map(request => {
          const preview = previewArguments(request.arguments)
          return <div key={request.id} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap items-center gap-2"><p className="font-mono text-sm font-medium">{request.tool_name}</p>{request.proposed_by_agent_run_id && <Badge variant="secondary" className="text-[10px]">Proposed by AI agent</Badge>}{request.status === 'pending' && request.requestedByYou && <Badge variant="outline" className="text-[10px]">You queued this</Badge>}{request.self_approved && <Badge variant="outline" className="border-amber-300 text-[10px] text-amber-700">Self-approved</Badge>}</div><Badge variant={request.status === 'pending' ? 'default' : 'outline'}>{request.status}</Badge></div>
            <pre className="mt-2 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-xs">{preview.text}{preview.truncated ? '\n… (shortened)' : ''}</pre>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500"><span>Requested {new Date(request.created_at).toLocaleString()}</span>{request.outcome_summary && <span>{request.outcome_summary}</span>}</div>
            {request.status === 'pending' && request.requestedByYou && soleReviewer === false && <p className="mt-3 text-xs text-amber-700" data-testid="needs-other-reviewer">You queued this, so another owner or admin must approve it. You can still reject it.</p>}
            {request.status === 'pending' && <div className="mt-3 flex justify-end gap-2"><Button variant="outline" size="sm" onClick={() => setDecide({ request, decision: 'reject' })}><X className="mr-2 size-3.5" />Reject</Button><Button size="sm" disabled={request.requestedByYou === true && soleReviewer === false} onClick={() => setDecide({ request, decision: 'approve' })}><Check className="mr-2 size-3.5" />Approve and run</Button></div>}
          </div>
        })}
      </CardContent></Card>

    <Dialog open={Boolean(decide)} onOpenChange={o => { if (!o && !deciding) setDecide(null) }}><DialogContent><DialogHeader><DialogTitle>{decide?.decision === 'approve' ? 'Run this tool now?' : 'Reject this request?'}</DialogTitle><DialogDescription>{decide?.decision === 'approve' ? `LaylaFlow will call “${decide.request.tool_name}” on ${server.name} once, with exactly the arguments shown in the list. It cannot be run again.${decide.request.requestedByYou && soleReviewer === true ? ' You are the only owner or admin, so this will be recorded as self-approved.' : ''}` : 'The request will be closed and nothing will be sent.'}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setDecide(null)} disabled={deciding}>Cancel</Button><Button variant={decide?.decision === 'approve' ? 'default' : 'destructive'} onClick={() => void submitDecision()} disabled={deciding}>{deciding ? 'Working…' : decide?.decision === 'approve' ? 'Approve and run' : 'Reject'}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={Boolean(result)} onOpenChange={o => { if (!o) setResult(null) }}><DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle>{result?.status === 'succeeded' ? 'Tool call completed' : 'Tool call failed'}</DialogTitle><DialogDescription>This result is shown once and is not stored. It comes from a remote server, so treat it as untrusted.</DialogDescription></DialogHeader><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-3 text-xs">{result?.text || '(no text returned)'}{result?.truncated ? '\n… (shortened)' : ''}</pre><DialogFooter><Button onClick={() => setResult(null)}>Close</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
